import "fake-indexeddb/auto";
import { afterAll, beforeEach, expect, test } from "bun:test";
import { type LocalDataset, removeLocalDataset, saveLocalDataset } from "../db/db";
import { alerts, forget, manifest, publishedCountries, searchCountries } from "./repo";

const realFetch = globalThis.fetch;
/** What each published file answers; one that is not there cannot be read. */
let files: Record<string, unknown> = {};

beforeEach(async () => {
  await removeLocalDataset("fr");
  forget();
  files = {};
  globalThis.fetch = (async (url: string) => {
    const path = String(url).replace(/^.*data\//, "");
    if (!Object.hasOwn(files, path)) throw new TypeError("Failed to fetch");
    return Response.json(files[path]);
  }) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

test("alerts that cannot be read are not an empty list, and are read again", async () => {
  expect(await alerts("fr").catch(() => "unread")).toBe("unread");
  files["fr/alerts.json"] = [];
  expect(await alerts("fr")).toEqual([]);
});

test("an index imported without its alert files does not silence the published alerts", async () => {
  const published = [{ id: "a1", medIds: ["1"], kind: "shortage", title: "Rupture" }];
  const dataset = { country: "fr", manifest: {}, search: [], alerts: [] } as unknown;
  await saveLocalDataset(dataset as LocalDataset, [], {});
  expect(await alerts("fr").catch(() => "unread")).toBe("unread");
  files["fr/alerts.json"] = published;
  expect(await alerts("fr")).toEqual(published as never);
  // Its own ones when it has some.
  const own = [{ ...published[0], id: "a2" }];
  await saveLocalDataset({ ...(dataset as LocalDataset), alerts: own as never }, [], {});
  expect(await alerts("fr")).toEqual(own as never);
  // A country the site publishes nothing for has no other alerts to read.
  forget();
  await saveLocalDataset(dataset as LocalDataset, [], {});
  globalThis.fetch = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
  expect(await alerts("fr")).toEqual([]);
});

test("a manifest that failed once is asked again", async () => {
  expect(await manifest("fr")).toBeNull();
  files["fr/manifest.json"] = { country: "fr" };
  expect(await manifest("fr")).toMatchObject({ country: "fr" });
});

test("without the list of countries, none is taken for a country without an index", async () => {
  expect(await publishedCountries()).toContain("fr");
});

test("a country whose index could not be read is not a country without a match", async () => {
  expect(await searchCountries(["fr"], "doliprane")).toMatchObject({ hits: [], failed: ["fr"] });
  files["fr/manifest.json"] = { search: "static" };
  expect((await searchCountries(["fr"], "doliprane")).failed).toEqual(["fr"]);
  files["fr/search.json"] = [{ i: "1", n: "DOLIPRANE", s: "", m: 1 }];
  expect(await searchCountries(["fr"], "doliprane")).toMatchObject({
    hits: [{ country: "fr", id: "1" }],
    failed: [],
  });
});

test("a live search that failed is said, next to what the others found", async () => {
  files["fr/manifest.json"] = { search: "static" };
  files["fr/search.json"] = [{ i: "1", n: "DOLIPRANE", s: "", m: 1 }];
  files["us/manifest.json"] = { search: "live" };
  const res = await searchCountries(["fr", "us"], "doliprane", {
    live: true,
    liveSearch: async () => {
      throw new Error("openFDA: HTTP 503");
    },
  });
  expect(res).toMatchObject({ hits: [{ id: "1" }], liveCountries: [], failed: ["us"] });
  // Before the search is submitted, that country was not asked: nothing failed.
  expect((await searchCountries(["fr", "us"], "doliprane")).failed).toEqual([]);
});
