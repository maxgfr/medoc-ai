import "fake-indexeddb/auto";
import { afterAll, beforeEach, expect, test } from "bun:test";
import { removeLocalDataset } from "../db/db";
import { alerts, forget, manifest, publishedCountries } from "./repo";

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

test("a manifest that failed once is asked again", async () => {
  expect(await manifest("fr")).toBeNull();
  files["fr/manifest.json"] = { country: "fr" };
  expect(await manifest("fr")).toMatchObject({ country: "fr" });
});

test("without the list of countries, none is taken for a country without an index", async () => {
  expect(await publishedCountries()).toContain("fr");
});
