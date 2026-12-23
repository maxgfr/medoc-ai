import "fake-indexeddb/auto";
import { afterAll, beforeEach, expect, test } from "bun:test";
import { unitedStates } from "../countries/us";
import { removeLocalDataset } from "../db/db";
import { IncompleteDownload, NoOfflineStorage, prefetchCountry } from "./localImport";
import { forget } from "./repo";

const realFetch = globalThis.fetch;
let asked: string[] = [];
let answer: (url: string) => Response;

beforeEach(async () => {
  // Every test file shares one database: an index another one imported would be read instead.
  await removeLocalDataset("fr");
  forget();
  asked = [];
  // A browser that stores; what it stores is looked at in the tests below.
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: { open: async () => ({ put: async () => {} }) },
  });
  globalThis.fetch = (async (url: string) => {
    asked.push(String(url).replace(/^.*data\//, ""));
    return answer(String(url));
  }) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  Reflect.deleteProperty(globalThis, "caches");
});

const manifest = (search: string) => (url: string) =>
  Response.json(url.endsWith("manifest.json") ? { search } : {});

test("an offline scan needs the medicines too, not only their codes", async () => {
  answer = manifest("static");
  await prefetchCountry("fr");
  for (const f of ["fr/search.json", "fr/alerts.json", "fr/codes/ff.json", "fr/meds/00.json"])
    expect(asked).toContain(f);
  expect(asked.filter((f) => f.startsWith("fr/meds/"))).toHaveLength(256);
});

test("a country searched live has no search file to miss", async () => {
  answer = manifest("live");
  await prefetchCountry("us");
  expect(asked).not.toContain("us/search.json");
});

test("a file that could not be read is said, not counted as available", async () => {
  answer = (url) =>
    url.endsWith("meds/0a.json") ? new Response("", { status: 503 }) : manifest("static")(url);
  const err = await prefetchCountry("fr").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(IncompleteDownload);
  expect((err as IncompleteDownload).files).toBe(1);
});

test("on a first visit, before the service worker answers, the copies are still put where it looks", async () => {
  const kept = new Map<string, string[]>();
  let full = false;
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: {
      open: async (name: string) => ({
        put: async (url: string, res: Response) => {
          if (full && url.includes("/meds/")) throw new DOMException("Full", "QuotaExceededError");
          await res.arrayBuffer();
          kept.set(name, [...(kept.get(name) ?? []), url.replace(/^.*data\//, "")]);
        },
      }),
    },
  });
  try {
    answer = manifest("static");
    await prefetchCountry("fr");
    expect(kept.get("medoc-index")).toContain("fr/manifest.json");
    expect(kept.get("medoc-data")).toContain("fr/meds/00.json");
    // What the browser had no room for is not said to be available.
    full = true;
    const err = await prefetchCountry("fr").catch((e: unknown) => e);
    expect((err as IncompleteDownload).files).toBe(256);
  } finally {
    Reflect.deleteProperty(globalThis, "caches");
  }
});

test("a browser that stores nothing is not told the country is available offline", async () => {
  answer = manifest("static");
  Reflect.deleteProperty(globalThis, "caches");
  expect(await prefetchCountry("fr").catch((e: unknown) => e)).toBeInstanceOf(NoOfflineStorage);
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: {
      open: async () => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    },
  });
  expect(await prefetchCountry("fr").catch((e: unknown) => e)).toBeInstanceOf(NoOfflineStorage);
  expect(asked).toEqual([]);
});

test("the search file is not left out because the manifest could not be read", async () => {
  answer = (url) =>
    /(manifest|search)\.json$/.test(url) ? new Response("", { status: 503 }) : Response.json({});
  const err = await prefetchCountry("fr").catch((e: unknown) => e);
  expect((err as IncompleteDownload).files).toBe(2);
});

test("a US label carries the date of its text, not one of a check that did not happen", async () => {
  answer = () =>
    Response.json({ results: [{ effective_time: "20240131", purpose: ["Pain reliever"] }] });
  const docs = await unitedStates.docs({ id: "1", docs: "live", ref: "set" } as never);
  expect(docs).toMatchObject({ fetchedAt: "", updatedAt: "2024-01-31" });
});
