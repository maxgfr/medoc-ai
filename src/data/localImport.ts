/** Runs the import worker and stores its index in IndexedDB, in place of the published one. */
import { type CountryId, SHARDS, searchEntry } from "../../shared/schema";
import { saveLocalDataset } from "../db/db";
import type { ImportRequest, ImportResponse } from "./import.worker";
import { forget, keepForOffline, manifest } from "./repo";

export async function importFiles(country: CountryId, files: File[]): Promise<number> {
  const payload: ImportRequest = {
    country,
    files: await Promise.all(
      files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
    ),
  };
  const worker = new Worker(new URL("./import.worker.ts", import.meta.url), { type: "module" });
  try {
    const res = await new Promise<ImportResponse>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<ImportResponse>) => resolve(e.data);
      worker.onerror = (e) => reject(new Error(e.message));
      worker.postMessage(
        payload,
        payload.files.map((f) => f.bytes.buffer as ArrayBuffer),
      );
    });
    if (!res.ok) throw res.missing ? new MissingFile(res.error) : new Error(res.error);
    await saveLocalDataset(
      { country, manifest: res.manifest, search: res.meds.map(searchEntry), alerts: res.alerts },
      res.meds,
      res.codes,
    );
    forget(country);
    return res.meds.length;
  } finally {
    worker.terminate();
  }
}

/**
 * Keeps a country's codes, medicines and search index in the browser, for scans
 * without a network. Throws when some could not be read or stored: a scan would
 * then fail on them.
 */
export async function prefetchCountry(
  country: CountryId,
  onProgress?: (done: number, total: number) => void,
): Promise<void> {
  try {
    // Known before 500 files are downloaded for nothing. `caches` itself may not exist.
    await caches.open("medoc-data");
  } catch {
    throw new NoOfflineStorage();
  }
  const base = `${import.meta.env.BASE_URL}data/${country}`;
  const about = await manifest(country);
  const shards = Array.from({ length: SHARDS }, (_, i) => i.toString(16).padStart(2, "0"));
  const urls = [
    `${base}/manifest.json`,
    `${base}/alerts.json`,
    // Left out only when the country is known to have none.
    ...(!about || about.search === "static" ? [`${base}/search.json`] : []),
    ...shards.flatMap((s) => [`${base}/codes/${s}.json`, `${base}/meds/${s}.json`]),
  ];
  let done = 0;
  let failed = 0;
  const queue = [...urls];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let url = queue.shift(); url; url = queue.shift()) {
        // Read to the end: a response cut halfway is not kept.
        const ok = await fetch(url, { cache: "no-cache" })
          .then(async (res) => {
            if (!res.ok) return false;
            const copy = res.clone();
            await res.arrayBuffer();
            await keepForOffline(url, copy);
            return true;
          })
          .catch(() => false);
        if (!ok) failed++;
        onProgress?.(++done, urls.length);
      }
    }),
  );
  if (failed) throw new IncompleteDownload(failed);
}

export class IncompleteDownload extends Error {
  constructor(readonly files: number) {
    super(`${files} files could not be downloaded`);
  }
}

/** The browser keeps nothing for this site (blocked, or a private window). */
export class NoOfflineStorage extends Error {}

/** The files given to an import lack the one named, or it holds nothing. */
export class MissingFile extends Error {}
