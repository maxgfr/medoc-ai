/**
 * What a person enters (profiles, boxes, treatments and the doses they recorded) on a storage that
 * belongs to them (a private repository, a bucket, a folder), with localkeep, which encrypts it end
 * to end. The rest stays on the device: the AI settings and its key, the answers and the medicine
 * data kept to go faster, the profile and the country in use, the reminders.
 */
import { type Adapter, createKeep, KeepError } from "localkeep";
import { exchange, shareProfiles } from "../db/db";
import type { Treatment } from "../db/model";
import { createTranslator, initialLocale } from "../i18n";
import {
  idleProfiles,
  isRecord,
  labelOf,
  mergeRecord,
  nothingPending,
  type Records,
  same,
  settle,
  toChanges,
  toRecords,
} from "./records";
import { APPLIED_EVENT } from "./switch";

export { mountPanel } from "localkeep/panel";

const pending = nothingPending();
const isLeftAlone = (key: string) => pending.unreadable.has(key) || pending.waiting.has(key);

/** The medicine of each treatment, as last read. */
let names = new Map<string, string>();

export const adapter: Adapter = {
  app: "medoc-ai",
  schema: 1,
  // `exchange` compares in the transaction that writes.
  atomic: true,
  // One that is left alone is not there, and was not deleted.
  owns: (key) => (isLeftAlone(key) ? undefined : isRecord(key)),
  skip: isLeftAlone,
  label: (key, value) => labelOf(key, value, names),
  merge: mergeRecord,

  async read() {
    let records: Records = new Map();
    let fresh: string[] = [];
    await exchange((rows, shared) => {
      const idle = idleProfiles(rows, shared);
      records = toRecords(rows, idle);
      fresh = rows.profiles.map((p) => p.id).filter((id) => !idle.has(id) && !shared.includes(id));
      return undefined;
    });
    // On a full storage too, what is here can be sent.
    if (fresh.length) await shareProfiles(fresh).catch(() => {});
    names = new Map(
      [...records].flatMap(([key, value]) =>
        key.startsWith("treatments/")
          ? [[key.slice("treatments/".length), (value as Treatment).name]]
          : [],
      ),
    );
    return records;
  },

  async apply({ put, remove, expected, signal, wrote }) {
    let isDone = false;
    let isAsGiven = true;
    await exchange((rows, shared) => {
      // Disconnected, or about to be erased, while this waited for its turn.
      if (signal?.aborted) throw new KeepError("stopped");
      const idle = idleProfiles(rows, shared);
      const here = toRecords(rows, idle);
      if ([...put.keys(), ...remove].some((key) => !same(here.get(key), expected.get(key))))
        return undefined;
      // Outside a sync, a version that is put back: nothing else is to come.
      const canWait = keep.state.syncing;
      const next = settle(here, { put, remove }, { pending, canWait });
      if (!next) return undefined;
      if (next.withoutDoses !== undefined) {
        const t = createTranslator(initialLocale(document.documentElement.lang.slice(0, 2), null));
        throw new KeepError("data", t("sync.copyWithoutDoses", { name: next.withoutDoses }));
      }
      isDone = true;
      ({ isAsGiven } = next);
      const changes = toChanges(rows, next.put, next.remove);
      if (changes.put.profiles.length) changes.remove.profiles.push(...idle);
      return changes;
    });
    if (!isDone || isAsGiven) return isDone;
    // What stays here, or was added, goes back to the storage.
    wrote?.();
    return false;
  },
};

export const keep = createKeep({
  adapter,
  onApplied: () => {
    window.dispatchEvent(new Event(APPLIED_EVENT));
  },
});

// Another `Date` each time, for the same sync.
const lastSync = () => keep.state.last?.getTime();
let last = lastSync();
keep.subscribe((state) => {
  if (state.syncing) return;
  pending.unreadable.clear();
  const isComplete = lastSync() !== last;
  last = lastSync();
  if (!pending.waiting.size) return;
  if (isComplete) for (const key of pending.waiting) pending.awaited.add(key);
  pending.waiting.clear();
  // That sync kept on the storage what has to come back: the next one brings it.
  if (isComplete) void keep.sync();
});
