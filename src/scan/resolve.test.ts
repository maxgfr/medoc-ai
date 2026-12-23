import "fake-indexeddb/auto";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { type ParsedCode, parseCode } from "../../shared/codes/gs1";
import { type CountryId, type Manifest, type Medicine, shardOf } from "../../shared/schema";
import { codeToId, forget, interleave, isOld, rank } from "../data/repo";
import { countryOrder, owners, printedExpiry, resolveCodes, Unreachable } from "./resolve";

const all = ["fr", "de", "us", "uk"] as const;

describe("which country a code is looked up in first", () => {
  test("the country that issued the code, whatever the search scope", () => {
    const cip = parseCode("3400935955838");
    const pzn = parseCode("-00240365");
    const upc = parseCode("371309001051");
    if (!cip || !pzn || !upc) throw new Error("fixtures");
    expect(countryOrder(cip, "us", [...all])[0]).toBe("fr");
    expect(countryOrder(pzn, "all", [...all])[0]).toBe("de");
    expect(countryOrder(upc, "fr", [...all])[0]).toBe("us");
    expect(owners(pzn)).toEqual(["de"]);
  });

  test("otherwise the scope's country, then every other one", () => {
    const unknown = parseCode("1234567");
    if (!unknown) throw new Error("fixture");
    expect(countryOrder(unknown, "us", [...all])).toEqual(["us", "fr", "de", "uk"]);
    expect(countryOrder(unknown, "all", ["fr", "de"])).toEqual(["fr", "de"]);
    expect(countryOrder(unknown, "uk", ["fr", "de"])).toEqual(["fr", "de"]);
  });
});

describe("search across countries", () => {
  test("results are taken in turns, so every country shows its best ones", () => {
    expect(interleave([["fr1", "fr2", "fr3", "fr4"], ["de1"], [], ["us1", "us2"]], 5)).toEqual([
      "fr1",
      "de1",
      "us1",
      "fr2",
      "us2",
    ]);
  });
});

describe("index age", () => {
  const m = (generatedAt: string) => ({ generatedAt }) as Manifest;
  test("an index built twice a day stays current through one failed update, not through a day of them", () => {
    const now = Date.parse("2026-10-28T12:00:00Z");
    expect(isOld(m("2026-10-28T11:57:00Z"), now)).toBe(false);
    // The 04:17 and yesterday's 16:17 builds failed: the data is from yesterday morning.
    expect(isOld(m("2026-10-27T10:30:00Z"), now)).toBe(false);
    expect(isOld(m("2026-10-27T09:30:00Z"), now)).toBe(true);
  });

  test("a failed attempt alone does not make recent data old", () => {
    const now = Date.parse("2026-10-28T12:35:00Z");
    expect(
      isOld({ ...m("2026-10-28T12:25:51Z"), stale: "The operation timed out." } as Manifest, now),
    ).toBe(false);
  });
});

const code = (raw: string): ParsedCode => {
  const c = parseCode(raw);
  if (!c) throw new Error(raw);
  return c;
};

describe("the medicines a code may be", () => {
  /** country → pack key → medicine id; what the published index would answer. */
  let index: Partial<Record<CountryId, Record<string, string>>> = {};
  let offline: CountryId[] = [];
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    forget();
    index = {};
    offline = [];
    globalThis.fetch = (async (input: string) => {
      const m = /data\/([a-z]{2})\/(codes|meds)\/([0-9a-f]{2})\.json$/.exec(String(input));
      if (!m) throw new TypeError("Failed to fetch");
      const country = m[1] as CountryId;
      if (offline.includes(country)) throw new TypeError("Failed to fetch");
      const codes = index[country] ?? {};
      const body: Record<string, unknown> = {};
      for (const [key, id] of Object.entries(codes)) {
        if (m[2] === "codes" && shardOf(key) === m[3]) body[key] = id;
        if (m[2] === "meds" && shardOf(id) === m[3])
          body[id] = { id, country, name: `${country} ${id}` } as Medicine;
      }
      return Response.json(body);
    }) as unknown as typeof fetch;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const names = async (raws: string[], available: CountryId[] = ["fr", "de", "us"]) =>
    (await resolveCodes(raws.map(code), "all", available)).map((r) => r.med.name);

  test("seven digits that are a French CIP7 and a German PZN are both offered, never one of them alone", async () => {
    index = { fr: { "0240365": "A" }, de: { "00240365": "B" }, us: {} };
    expect(await names(["0240365"])).toEqual(["fr A", "de B"]);
  });

  test("an 11-digit US number that fits two packages offers both", async () => {
    // 0 1234 050601 and 01234 0 50601: the padding zero may be the first or the sixth digit.
    index.us = { "1234050601": "X", "0123450601": "Y" };
    expect(await names(["01234050601"])).toEqual(["us X", "us Y"]);
  });

  test("a code that names its country is one medicine", async () => {
    index = { fr: { "3400935955838": "A" }, de: {}, us: {} };
    expect(await names(["3400935955838"])).toEqual(["fr A"]);
  });

  test("two codes of one box are one medicine, with the lot; two boxes are two", async () => {
    index = { fr: { "3400935955838": "A", "3400956369553": "B" }, de: {}, us: {} };
    const box = ["3400935955838", "(01)03400935955838(17)270400(10)LOT42"];
    const found = await resolveCodes(box.map(code), "all", ["fr"]);
    expect(found.map((r) => [r.med.id, r.code.lot, r.code.expiry])).toEqual([
      ["A", "LOT42", "2027-04-30"],
    ]);
    expect(await names(["3400935955838", "3400956369553"])).toEqual(["fr A", "fr B"]);
    // Other digits printed next to the pack code are not a medicine of their own.
    index.us = { "1234567890": "X" };
    expect(await names(["1234567890", "3400935955838"])).toEqual(["fr A"]);
  });

  test("two boxes of one medicine are two, each with its own lot and expiry", async () => {
    index = { fr: { "3400935955838": "A" }, de: {}, us: {} };
    const boxes = [
      "3400935955838",
      "(01)03400935955838(17)270400(10)LOT42",
      "(01)03400935955838(17)261200(10)LOT7",
    ];
    const found = await resolveCodes(boxes.map(code), "all", ["fr"]);
    expect(found.map((r) => [r.med.id, r.code.lot, r.code.expiry])).toEqual([
      ["A", "LOT42", "2027-04-30"],
      ["A", "LOT7", "2026-12-31"],
    ]);
    // Same lot, same expiry: the serial numbers tell the boxes apart.
    const twins = ["1", "2"].map((n) => code(`(01)03400935955838(17)270400(10)LOT42(21)SN${n}`));
    expect(await resolveCodes(twins, "all", ["fr"])).toHaveLength(2);
  });

  test("a medicine found while another country could not be read is not the only one possible", async () => {
    index = { fr: { "0240365": "A", "3400935955838": "A" }, de: { "00240365": "B" }, us: {} };
    offline = ["de"];
    const unread: CountryId[] = [];
    const look = async (raw: string) => {
      const found = await resolveCodes([code(raw)], "all", ["fr", "de", "us"], (c) =>
        unread.push(...c),
      );
      return found.map((r) => r.med.name);
    };
    expect(await look("0240365")).toEqual(["fr A"]);
    expect(unread).toEqual(["de"]);
    // A code that names its country cannot be a medicine of the one that was not read.
    unread.length = 0;
    expect(await look("3400935955838")).toEqual(["fr A"]);
    expect(unread).toEqual([]);
  });

  test("of two boxes, the one whose country could not be read is said", async () => {
    index = { fr: { "3400935955838": "A" }, de: { "00240365": "B" }, us: {} };
    offline = ["de"];
    const unread: CountryId[] = [];
    const boxes = ["3400935955838", "-00240365"].map(code);
    const found = await resolveCodes(boxes, "all", ["fr", "de"], (c) => unread.push(...c));
    expect(found.map((r) => r.med.name)).toEqual(["fr A"]);
    expect(unread).toEqual(["de"]);
  });

  test("an index that cannot be read is not a code that does not exist", async () => {
    index = { fr: {}, de: {}, us: {} };
    expect(await names(["3400935955838"])).toEqual([]);
    forget();
    offline = ["fr"];
    const err = await names(["3400935955838"]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Unreachable);
    expect((err as Unreachable).countries).toEqual(["fr"]);
    // What the shard holds, and not what every object has.
    offline = [];
    expect(await codeToId("fr", "constructor")).toBeUndefined();
  });
});

test("an expiry printed as a month lasts until its last day", () => {
  expect(printedExpiry("2027-04")).toBe("2027-04-30");
  expect(printedExpiry("2028-02")).toBe("2028-02-29");
  expect(printedExpiry("2027-04-15")).toBe("2027-04-15");
  for (const bad of ["2027-13", "2027-02-31", "04/2027", ""])
    expect(printedExpiry(bad)).toBeUndefined();
});

test("a withdrawn medicine's exact name comes before a marketed one that only looks like it", () => {
  const list = [
    { i: "alike", m: 1 as const, score: 9 },
    { i: "exact", m: 0 as const, score: 20 },
    { i: "same, sold", m: 1 as const, score: 20 },
  ];
  expect(rank(list).map((x) => x.i)).toEqual(["same, sold", "exact", "alike"]);
});

test("an index without a readable date is not taken for a current one", () => {
  expect(isOld({ generatedAt: "" } as Manifest)).toBe(true);
});
