/**
 * Reads a country's index: the one published with the site (public/data, built
 * by the GitHub Action) or, when someone imported the source files in the
 * browser, the local one in IndexedDB. Every fetch goes through the service
 * worker, which keeps what was read for offline use.
 */
import MiniSearch from "minisearch";
import {
  type Alert,
  COUNTRIES,
  type CountryId,
  Docs,
  type Manifest,
  type Medicine,
  type SearchEntry,
  shardOf,
} from "../../shared/schema";
import { localCode, localDataset, localMedicine } from "../db/db";

const BASE = `${import.meta.env.BASE_URL}data`;

/**
 * Every read asks the server whether the file changed (ETag, a 304 costs
 * nothing), so an online app never shows an older index than the published
 * one; offline, the service worker answers with its last copy.
 */
const FRESH: RequestInit = { cache: "no-cache" };

class HttpError extends Error {
  constructor(
    path: string,
    readonly status: number,
  ) {
    super(`${path}: HTTP ${status}`);
  }
}

/**
 * Puts a file where the service worker looks for it without a network (the caches of
 * vite.config.ts). Throws when the browser has no storage for it, or no room left.
 */
export async function keepForOffline(url: string, res: Response): Promise<void> {
  const daily = /\/(countries|manifest|alerts)\.json$/.test(url);
  const cache = await caches.open(daily ? "medoc-index" : "medoc-data");
  await cache.put(url, res);
}

async function getJson<T>(path: string): Promise<T> {
  const url = `${BASE}/${path}`;
  const res = await fetch(url, FRESH);
  if (!res.ok) throw new HttpError(path, res.status);
  // The service worker answers, and keeps what it answers, from the second visit on.
  if (typeof caches !== "undefined" && !navigator.serviceWorker?.controller)
    void keepForOffline(url, res.clone()).catch(() => {});
  return (await res.json()) as T;
}

const memo = new Map<string, Promise<unknown>>();
function once<T>(key: string, load: () => Promise<T>): Promise<T> {
  let p = memo.get(key) as Promise<T> | undefined;
  if (!p) {
    p = load();
    memo.set(key, p);
    p.catch(() => memo.delete(key));
  }
  return p;
}

/** Forgets what was read, so the next read asks again (after an import or a refresh). */
export function forget(country?: CountryId): void {
  for (const k of [...memo.keys()]) if (!country || k.includes(`:${country}`)) memo.delete(k);
}

/** Every one of them until the list is read once: each index then says itself whether it can be read. */
let published: CountryId[] = [...COUNTRIES];

/** The countries the published site has an index for. */
export async function publishedCountries(): Promise<CountryId[]> {
  published = await once("countries:all", () => getJson<CountryId[]>("countries.json")).catch(
    () => published,
  );
  return published;
}

/** What a country's index says of itself, or null when it could not be read this time. */
export async function manifest(country: CountryId): Promise<Manifest | null> {
  const local = await localDataset(country);
  if (local) return local.manifest;
  // Only an answer is kept: a failure is asked again.
  return once(`manifest:${country}`, () => getJson<Manifest>(`${country}/manifest.json`)).catch(
    () => null,
  );
}

/**
 * The index is built twice a day. Data is current while it is younger than 26
 * hours: one failed update (a source briefly down) leaves it current; a day of
 * them does not. A failed attempt is shown apart (manifest.stale), not as old data.
 */
export const OLD_AFTER_MS = 26 * 3_600_000;

export function isOld(m: Manifest, now = Date.now()): boolean {
  // Written this way round, a date that cannot be read counts as old.
  return !(now - Date.parse(m.generatedAt) <= OLD_AFTER_MS);
}

/** Where a country's index comes from. */
export async function sourceOf(country: CountryId): Promise<"local" | "published" | "none"> {
  if (await localDataset(country)) return "local";
  return (await manifest(country)) ? "published" : "none";
}

/**
 * The medicine id a pack code is, if the index has it. An index that cannot be
 * read (offline) throws: "not found" is only said of an index that was read.
 */
export async function codeToId(country: CountryId, code: string): Promise<string | undefined> {
  if (await localDataset(country)) return localCode(country, code);
  const shard = await once(`codes:${country}:${shardOf(code)}`, () =>
    getJson<Record<string, string>>(`${country}/codes/${shardOf(code)}.json`),
  ).catch((err: unknown) => {
    if (err instanceof HttpError && err.status === 404) return {} as Record<string, string>;
    throw err;
  });
  return Object.hasOwn(shard, code) ? shard[code] : undefined;
}

export async function medicine(country: CountryId, id: string): Promise<Medicine | undefined> {
  if (await localDataset(country)) return localMedicine(country, id);
  const shard = await once(`meds:${country}:${shardOf(id)}`, () =>
    getJson<Record<string, Medicine>>(`${country}/meds/${shardOf(id)}.json`),
  );
  return shard[id];
}

/**
 * Throws when they cannot be read: no alert is only said of a file that was read. An index
 * imported here without its alert files (only the medicines are required) says nothing of them:
 * the published ones are read then, if the site has that country.
 */
export async function alerts(country: CountryId): Promise<Alert[]> {
  const local = await localDataset(country);
  if (local?.alerts.length) return local.alerts;
  return once(`alerts:${country}`, () => getJson<Alert[]>(`${country}/alerts.json`)).catch(
    (err: unknown) => {
      if (local && err instanceof HttpError && err.status === 404) return [];
      throw err;
    },
  );
}

export interface Hit {
  country: CountryId;
  id: string;
  name: string;
  substances: string;
  holder?: string;
  form?: string;
  marketed: boolean;
  /** Relevance, comparable within one search. */
  score?: number;
}

const toHit = (country: CountryId, e: SearchEntry & { score?: number }): Hit => ({
  country,
  id: e.i,
  name: e.n,
  substances: e.s,
  ...(e.h ? { holder: e.h } : {}),
  ...(e.f ? { form: e.f } : {}),
  marketed: e.m === 1,
  ...(e.score !== undefined ? { score: e.score } : {}),
});

/** Accents and case do not matter: "paracetamol" finds "PARACÉTAMOL". */
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

function buildIndex(entries: SearchEntry[]): MiniSearch<SearchEntry> {
  const index = new MiniSearch<SearchEntry>({
    idField: "i",
    fields: ["n", "s", "h"],
    storeFields: ["i", "n", "s", "h", "f", "m"],
    processTerm: (t) => fold(t),
    searchOptions: { boost: { n: 3, s: 2 }, prefix: true, fuzzy: 0.2, combineWith: "AND" },
  });
  // MiniSearch refuses a duplicate id outright: one bad record must not empty a country's search.
  const seen = new Set<string>();
  index.addAll(entries.filter((e) => !seen.has(e.i) && seen.add(e.i)));
  return index;
}

/**
 * Best matches first. A medicine that is not sold any more counts for less, but
 * its exact name still comes before a marketed one that is only spelled like it.
 */
export function rank<T extends { m: 0 | 1; score: number }>(results: T[]): T[] {
  const weight = (r: T) => r.score * (r.m ? 1 : 0.6);
  return [...results].sort((a, b) => weight(b) - weight(a));
}

async function searchIndex(country: CountryId): Promise<MiniSearch<SearchEntry> | null> {
  return once(`search:${country}`, async () => {
    const local = await localDataset(country);
    if (local) return buildIndex(local.search);
    const m = await manifest(country);
    if (!m) throw new Error(`${country}: the manifest could not be read`);
    if (m.search !== "static") return null;
    return buildIndex(await getJson<SearchEntry[]>(`${country}/search.json`));
  });
}

/**
 * Searches the static index; null when the country searches through a live API instead.
 * Throws when the index cannot be read: "no match" is only said of an index that was.
 */
export async function searchStatic(
  country: CountryId,
  query: string,
  limit = 30,
): Promise<Hit[] | null> {
  const index = await searchIndex(country);
  if (!index) return null;
  const results = index.search(query) as unknown as (SearchEntry & { score: number })[];
  return rank(results)
    .slice(0, limit)
    .map((e) => toHit(country, e));
}

/**
 * Searches several countries at once and merges their results in turns (the
 * scores of separate indexes do not compare). Countries without a static index
 * are searched through their live API only when `live` is set (a submitted
 * search), to spare the API's quota. `failed` are the ones that could not be
 * searched: the hits say nothing of their medicines.
 */
export async function searchCountries(
  countries: CountryId[],
  query: string,
  {
    live = false,
    limit = 40,
    liveSearch,
  }: {
    live?: boolean;
    limit?: number;
    liveSearch?: (c: CountryId, q: string) => Promise<Hit[]> | undefined;
  } = {},
): Promise<{ hits: Hit[]; liveCountries: CountryId[]; failed: CountryId[] }> {
  const liveCountries: CountryId[] = [];
  const failed: CountryId[] = [];
  const lists = await Promise.all(
    countries.map(async (c) => {
      try {
        const found = await searchStatic(c, query, limit);
        if (found) return found;
        if (!live) return [];
        const fromApi = await liveSearch?.(c, query);
        if (!fromApi) return [];
        liveCountries.push(c);
        return fromApi;
      } catch {
        failed.push(c);
        return [];
      }
    }),
  );
  return { hits: interleave(lists, limit), liveCountries, failed };
}

/**
 * Each country's hits in their own order, taken in turns, so a country with
 * many matches does not hide the others' best ones.
 */
export function interleave<T>(lists: T[][], limit: number): T[] {
  const out: T[] = [];
  for (let i = 0; out.length < limit && lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const item = l[i];
      if (item !== undefined && out.length < limit) out.push(item);
    }
  }
  return out;
}

/** Gzip bytes or, if a server already decoded them, the JSON itself. */
async function gunzipJson(res: Response): Promise<unknown> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return JSON.parse(await new Response(stream).text());
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

/** A medicine's leaflet and RCP from the published docs/ folder. */
export async function staticDocs(country: CountryId, id: string): Promise<Docs | null> {
  return once(`docs:${country}:${id}`, async () => {
    const res = await fetch(`${BASE}/${country}/docs/${id}.json.gz`, FRESH);
    if (!res.ok) return null;
    return Docs.parse(await gunzipJson(res));
  });
}
