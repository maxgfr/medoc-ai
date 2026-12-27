/**
 * IndexedDB, through idb. Everything personal is kept here, on the device; `sync` is told of each
 * change to it, and does nothing unless a storage was set up.
 */
import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import type { Alert, CountryId, Manifest, Medicine, SearchEntry } from "../../shared/schema";
import { isDay, localDay, stopped } from "../reminders/schedule";
import { sync } from "../sync/switch";
import {
  Backup,
  hasOwnData,
  type Intake,
  type Item,
  onto,
  PROFILE_COLORS,
  type Profile,
  type Rows,
  type Treatment,
  uid,
  untouched,
} from "./model";

/** A country's index imported in the browser, used instead of the published one. */
export interface LocalDataset {
  country: CountryId;
  manifest: Manifest;
  search: SearchEntry[];
  alerts: Alert[];
}

interface MedocDB extends DBSchema {
  kv: { key: string; value: unknown };
  profiles: { key: string; value: Profile };
  items: { key: string; value: Item; indexes: { profileId: string } };
  treatments: { key: string; value: Treatment; indexes: { profileId: string } };
  intakes: { key: string; value: Intake; indexes: { treatmentId: string; date: string } };
  datasets: { key: string; value: LocalDataset };
  localMeds: { key: string; value: Medicine };
  localCodes: { key: string; value: string };
  aiCache: { key: string; value: { value: unknown; at: string } };
}

let dbp: Promise<IDBPDatabase<MedocDB>> | null = null;

/**
 * Whether a write was kept. An origin has a storage quota: once it is used up (or the browser
 * blocks site data), IndexedDB refuses writes.
 */
export async function kept(write: Promise<unknown>): Promise<boolean> {
  try {
    await write;
    return true;
  } catch {
    return false;
  }
}

export function db(): Promise<IDBPDatabase<MedocDB>> {
  // In an async function: a browser that blocks site data throws instead of rejecting.
  const open = async () =>
    openDB<MedocDB>("medoc-ai", 1, {
      upgrade(d) {
        d.createObjectStore("kv");
        d.createObjectStore("profiles", { keyPath: "id" });
        d.createObjectStore("items", { keyPath: "id" }).createIndex("profileId", "profileId");
        d.createObjectStore("treatments", { keyPath: "id" }).createIndex("profileId", "profileId");
        const intakes = d.createObjectStore("intakes", { keyPath: "id" });
        intakes.createIndex("treatmentId", "treatmentId");
        intakes.createIndex("date", "date");
        d.createObjectStore("datasets", { keyPath: "country" });
        d.createObjectStore("localMeds");
        d.createObjectStore("localCodes");
        d.createObjectStore("aiCache");
      },
      // A newer version of the app in another tab needs the database: never hold it back.
      blocking(_current, _blocked, event) {
        (event.target as IDBDatabase).close();
        dbp = null;
      },
      // iOS closes the database of an app left in the background: open it again at the next read.
      terminated() {
        dbp = null;
      },
    });
  if (!dbp) {
    dbp = open();
    dbp.catch(() => {
      dbp = null;
    });
  }
  return dbp;
}

export async function getKv<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get("kv", key)) as T | undefined;
}

export async function setKv(key: string, value: unknown): Promise<void> {
  await (await db()).put("kv", value, key);
}

export async function allProfiles(): Promise<Profile[]> {
  return (await (await db()).getAll("profiles")).sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
}

/** With `opened`, what the form opened with, only what was changed there is written. */
export async function putProfile(p: Profile, opened?: Profile): Promise<void> {
  const tx = (await db()).transaction("profiles", "readwrite");
  await atomic(tx, async () => {
    const now = opened && (await tx.store.get(p.id));
    await tx.store.put(now && opened ? onto(now, opened, p) : p);
  });
  sync.changed();
}

/**
 * The doses of the treatments deleted in the last day, as they were at that moment: the form of one,
 * still open in another window, puts it back with them.
 */
const DELETED_DOSES = "deletedDoses";
type DeletedDoses = Record<string, { at: number; doses: Intake[] }>;

const recentDoses = (kept: DeletedDoses | undefined, now: number) =>
  Object.entries(kept ?? {}).filter(([, d]) => now - d.at < 24 * 3600_000);

/** When the app opens: what was deleted for more than a day is not kept until the next deletion. */
export async function forgetDeletedDoses(): Promise<void> {
  const tx = (await db()).transaction("kv", "readwrite");
  const kept = (await tx.store.get(DELETED_DOSES)) as DeletedDoses | undefined;
  const recent = recentDoses(kept, Date.now());
  if (kept && recent.length < Object.keys(kept).length)
    await (recent.length
      ? tx.store.put(Object.fromEntries(recent), DELETED_DOSES)
      : tx.store.delete(DELETED_DOSES));
  await tx.done;
}

async function keepDoses(
  kv: { get(key: string): Promise<unknown>; put(value: unknown, key: string): Promise<unknown> },
  treatments: string[],
  intakes: Intake[],
): Promise<void> {
  const at = Date.now();
  const recent = recentDoses((await kv.get(DELETED_DOSES)) as DeletedDoses | undefined, at);
  const now = treatments.map((id) => [
    id,
    { at, doses: intakes.filter((i) => i.treatmentId === id) },
  ]);
  await kv.put(Object.fromEntries([...recent, ...now]), DELETED_DOSES);
}

/** A full storage has no room for the doses kept aside, and deleting is how to make some. */
async function deleting(work: (isKept: boolean) => Promise<void>): Promise<void> {
  await work(true).catch(() => work(false));
  sync.changed();
}

/** Deletes a profile and everything that is theirs. */
export async function deleteProfile(id: string): Promise<void> {
  await deleting(async (isKept) => {
    const tx = (await db()).transaction(["kv", ...PERSONAL], "readwrite");
    await atomic(tx, async () => {
      const intakes = await tx.objectStore("intakes").getAll();
      const treatments = await tx.objectStore("treatments").index("profileId").getAllKeys(id);
      if (isKept) await keepDoses(tx.objectStore("kv"), treatments, intakes);
      await tx.objectStore("profiles").delete(id);
      for (const key of treatments) await tx.objectStore("treatments").delete(key);
      for (const key of await tx.objectStore("items").index("profileId").getAllKeys(id))
        await tx.objectStore("items").delete(key);
      for (const i of intakes) if (i.profileId === id) await tx.objectStore("intakes").delete(i.id);
    });
  });
}

export async function itemsOf(profileId: string): Promise<Item[]> {
  return (await db()).getAllFromIndex("items", "profileId", profileId);
}

export async function allItems(): Promise<Item[]> {
  return (await db()).getAll("items");
}

/**
 * With `opened`, what the form opened with, only what was changed there is written. `person` is
 * whose box it is there: deleted elsewhere while the form was being filled in, they come back with
 * it, unless it was given to someone else meanwhile.
 */
export async function putItem(item: Item, opened?: Item, person?: Profile): Promise<void> {
  const tx = (await db()).transaction(["items", "profiles"], "readwrite");
  await atomic(tx, async () => {
    const items = tx.objectStore("items");
    const now = opened && (await items.get(item.id));
    const next = now && opened ? onto(now, opened, item) : item;
    await items.put(next);
    if (person?.id === next.profileId && !(await tx.objectStore("profiles").get(person.id)))
      await tx.objectStore("profiles").put(person);
  });
  sync.changed();
}

export async function deleteItem(id: string): Promise<void> {
  await (await db()).delete("items", id);
  sync.changed();
}

export async function treatmentsOf(profileId: string): Promise<Treatment[]> {
  return (await db()).getAllFromIndex("treatments", "profileId", profileId);
}

export async function allTreatments(): Promise<Treatment[]> {
  return (await db()).getAll("treatments");
}

export async function putTreatment(t: Treatment): Promise<void> {
  await (await db()).put("treatments", t);
  sync.changed();
}

/**
 * Saves a treatment that was edited. Given to someone else, it becomes a new one, theirs
 * from today: what the first person recorded stays with them, under a treatment that is over.
 * So does their box: the form offers each person their own only. One with nothing recorded is only
 * moved, unless another device may have recorded something in it.
 *
 * What an earlier version recorded has no amount: it takes the one the plan had until now.
 *
 * With `opened`, what the form opened with, only what was changed there is written. `false`,
 * and nothing is, when that does not go with what was stored since: the hours changed on both
 * sides, or a last day before the first one. The person has to look at it.
 *
 * Deleted elsewhere while the form was being filled in, it comes back with the person it is for,
 * and with the doses it had when it was deleted, as one already taken would be due again without
 * them. `last` is what the form knew of them: the doses may have changed since.
 */
export async function saveTreatment(
  edited: Treatment,
  today = localDay(new Date()),
  opened?: Treatment,
  last: { person?: Profile; doses?: Intake[] } = {},
): Promise<boolean> {
  const tx = (await db()).transaction(["kv", ...PERSONAL], "readwrite");
  let isSaved = true;
  await atomic(tx, async () => {
    const treatments = tx.objectStore("treatments");
    const stored = await treatments.get(edited.id);
    const deleted = (await tx.objectStore("kv").get(DELETED_DOSES)) as DeletedDoses | undefined;
    const doses = stored ? [] : (deleted?.[edited.id]?.doses ?? last.doses ?? []);
    const was = stored ?? (doses.length ? opened : undefined);
    const next = was && opened ? onto(was, opened, edited) : { ...edited };
    if (was && opened) {
      const hours = [was, opened, edited].map((t) => JSON.stringify(t.doses));
      const isImpossible = next.end !== undefined && next.end < next.start;
      if (new Set(hours).size === 3 || isImpossible) {
        isSaved = false;
        return;
      }
    }
    const profiles = tx.objectStore("profiles");
    if (last.person?.id === next.profileId && !(await profiles.get(last.person.id)))
      await profiles.put(last.person);
    for (const i of doses)
      if (!(await tx.objectStore("intakes").get(i.id))) await tx.objectStore("intakes").put(i);
    if (was) {
      const intakes = tx.objectStore("intakes");
      for (const i of await intakes.index("treatmentId").getAll(was.id)) {
        const [dose, ...others] = was.doses.filter((d) => d.time === i.time);
        if (i.amount === undefined && dose && !others.length)
          await intakes.put({ ...i, amount: dose.amount, unit: dose.unit });
      }
    }
    if (was && was.profileId !== next.profileId && next.itemId) {
      const box = await tx.objectStore("items").get(next.itemId);
      if (box?.profileId !== next.profileId) delete next.itemId;
    }
    const isGiven = was && was.profileId !== next.profileId;
    const recorded = isGiven
      ? await tx.objectStore("intakes").index("treatmentId").getAll(next.id)
      : [];
    if (!isGiven || !(sync.isSetUp() || recorded.some((i) => i.profileId === was.profileId))) {
      await treatments.put(next);
      return;
    }
    const over = next.end !== undefined && next.end < today;
    await treatments.put(stopped(was, today));
    // The same on another device that does the same: his doses are of one treatment, not of two.
    const id = `${was.id}:${next.profileId}`;
    await treatments.put({
      ...next,
      id: (await treatments.getKey(id)) ? uid() : id,
      start: next.start < today && !over ? today : next.start,
      createdAt: new Date().toISOString(),
    });
  });
  if (isSaved) sync.changed();
  return isSaved;
}

/** Every dose recorded in a treatment; nothing once it was deleted. */
export async function historyOf(treatmentId: string): Promise<Intake[] | undefined> {
  const tx = (await db()).transaction(["treatments", "intakes"], "readonly");
  if (!(await tx.objectStore("treatments").getKey(treatmentId))) return undefined;
  return tx.objectStore("intakes").index("treatmentId").getAll(treatmentId);
}

export async function deleteTreatment(id: string): Promise<void> {
  await deleting(async (isKept) => {
    const tx = (await db()).transaction(["kv", "treatments", "intakes"], "readwrite");
    await atomic(tx, async () => {
      const doses = await tx.objectStore("intakes").index("treatmentId").getAll(id);
      if (isKept) await keepDoses(tx.objectStore("kv"), [id], doses);
      await tx.objectStore("treatments").delete(id);
      for (const i of doses) await tx.objectStore("intakes").delete(i.id);
    });
  });
}

export async function intakesOn(date: string): Promise<Intake[]> {
  return (await db()).getAllFromIndex("intakes", "date", date);
}

export async function intakesOf(treatmentId: string): Promise<Intake[]> {
  return (await db()).getAllFromIndex("intakes", "treatmentId", treatmentId);
}

/** Whether what is stored of a dose is still what a page showed of it (`null`: nothing). */
const isAsSeen = (now: Intake | undefined, seen: Intake | null): boolean =>
  now?.status === seen?.status && now?.at === seen?.at;

/**
 * With `seen`, what the page showed of this dose (`null`: nothing): what another window recorded
 * since is not written over, but for a dose that is now said to be taken.
 */
export async function putIntake(i: Intake, seen?: Intake | null): Promise<void> {
  const tx = (await db()).transaction("intakes", "readwrite");
  await atomic(tx, async () => {
    const now = await tx.store.get(i.id);
    const isTaken =
      now?.profileId === i.profileId && now.status === "skipped" && i.status === "taken";
    if (seen === undefined || isAsSeen(now, seen) || isTaken) await tx.store.put(i);
  });
  sync.changed();
}

/** With `seen`, what the page showed of this dose: recorded again since, it stays. */
export async function deleteIntake(id: string, seen?: Intake): Promise<void> {
  const tx = (await db()).transaction("intakes", "readwrite");
  await atomic(tx, async () => {
    if (!seen || isAsSeen(await tx.store.get(id), seen)) await tx.store.delete(id);
  });
  sync.changed();
}

export async function aiCached<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get("aiCache", key))?.value as T | undefined;
}

/** Resolves once the write is committed, so a reload right after finds it. */
export async function setAiCache(key: string, value: unknown): Promise<void> {
  const tx = (await db()).transaction("aiCache", "readwrite");
  await tx.store.put({ value, at: new Date().toISOString() }, key);
  await tx.done;
}

export async function exportBackup(): Promise<Backup> {
  // One transaction: a treatment deleted meanwhile is in it with its doses, or not at all.
  const tx = (await db()).transaction(PERSONAL, "readonly");
  return {
    app: "medoc-ai",
    version: 1,
    exportedAt: new Date().toISOString(),
    profiles: await tx.objectStore("profiles").getAll(),
    items: await tx.objectStore("items").getAll(),
    treatments: await tx.objectStore("treatments").getAll(),
    intakes: await tx.objectStore("intakes").getAll(),
  };
}

/** Runs the writes of a transaction; when one is refused, none of them stays. */
async function atomic(
  tx: { done: Promise<void>; abort(): void },
  writes: () => Promise<void>,
): Promise<void> {
  try {
    await writes();
  } catch (err) {
    tx.done.catch(() => {});
    try {
      tx.abort();
    } catch {
      // The refused write already did.
    }
    throw err;
  }
  await tx.done;
}

/** Where a restore keeps what it replaced, next to what it wrote. */
const BEFORE_RESTORE = "beforeRestore";
const PERSONAL = ["profiles", "items", "treatments", "intakes"] as const;
/** `made`: the profile the app made because the backup had none. */
type LastRestore = { before: Rows; restored: Rows; made?: string };

/** What the last restore replaced, while it can still be undone. */
export async function lastRestore(): Promise<Rows | null> {
  return (await getKv<LastRestore>(BEFORE_RESTORE))?.before ?? null;
}

/** The profile the app makes when there is none. Undoing a restore that had none takes it away. */
export async function makeProfile(p: Profile): Promise<void> {
  const tx = (await db()).transaction(["kv", "profiles"], "readwrite");
  await atomic(tx, async () => {
    await tx.objectStore("profiles").put(p);
    const last = (await tx.objectStore("kv").get(BEFORE_RESTORE)) as LastRestore | undefined;
    if (last) await tx.objectStore("kv").put({ ...last, made: p.id }, BEFORE_RESTORE);
  });
  sync.changed();
}

/**
 * Replaces every profile, box, treatment and intake with the backup's. What was
 * there is kept aside in the same transaction, so a restore can be undone and
 * one that fails changes nothing.
 */
export async function importBackup(raw: unknown): Promise<Backup> {
  const backup = untangle(Backup.parse(raw));
  const { profiles, items, treatments, intakes } = backup;
  const d = await db();
  const tx = d.transaction(["kv", ...PERSONAL], "readwrite");
  await atomic(tx, async () => {
    // Read in the same transaction: a dose another tab records meanwhile is not lost.
    const before: Rows = {
      profiles: await tx.objectStore("profiles").getAll(),
      items: await tx.objectStore("items").getAll(),
      treatments: await tx.objectStore("treatments").getAll(),
      intakes: await tx.objectStore("intakes").getAll(),
    };
    // The other devices may have what is not here yet: that is asked about, and can be undone, too.
    if (hasOwnData(before) || sync.isSetUp())
      await tx
        .objectStore("kv")
        .put(
          { before, restored: { profiles, items, treatments, intakes } } satisfies LastRestore,
          BEFORE_RESTORE,
        );
    await tx.objectStore("kv").delete(DELETED_DOSES);
    for (const s of PERSONAL) await tx.objectStore(s).clear();
    for (const p of profiles) await tx.objectStore("profiles").put(p);
    for (const i of items) await tx.objectStore("items").put(i);
    for (const t of treatments) await tx.objectStore("treatments").put(t);
    for (const i of intakes) await tx.objectStore("intakes").put(i);
  });
  sync.changed();
  return backup;
}

/** Rows to write and ids to delete, store by store. */
export interface RowChanges {
  put: Rows;
  remove: Record<keyof Rows, string[]>;
}

/** The profiles that were sent to a storage of the person's own, or came from it (`src/sync`). */
const SHARED_PROFILES = "sharedProfiles";

/**
 * Every personal row, and the changes a sync makes to them, in one transaction: what it brings is
 * compared with what is stored at that moment. When `change` gives nothing, or throws, nothing is
 * written.
 */
export async function exchange(
  change: (rows: Rows, shared: string[]) => RowChanges | undefined,
): Promise<void> {
  const tx = (await db()).transaction(["kv", ...PERSONAL], "readwrite");
  await atomic(tx, async () => {
    const shared = ((await tx.objectStore("kv").get(SHARED_PROFILES)) ?? []) as string[];
    const rows: Rows = {
      profiles: await tx.objectStore("profiles").getAll(),
      items: await tx.objectStore("items").getAll(),
      treatments: await tx.objectStore("treatments").getAll(),
      intakes: await tx.objectStore("intakes").getAll(),
    };
    const changes = change(rows, shared);
    if (!changes) return;
    if (changes.remove.treatments.length)
      await keepDoses(tx.objectStore("kv"), changes.remove.treatments, rows.intakes);
    for (const s of PERSONAL) {
      for (const id of changes.remove[s]) await tx.objectStore(s).delete(id);
      for (const row of changes.put[s]) await tx.objectStore(s).put(row as never);
    }
    const more = changes.put.profiles.map((p) => p.id).filter((id) => !shared.includes(id));
    if (more.length) await tx.objectStore("kv").put([...shared, ...more], SHARED_PROFILES);
  });
}

/** Said of the profiles a sync is about to send. */
export async function shareProfiles(ids: string[]): Promise<void> {
  const tx = (await db()).transaction("kv", "readwrite");
  const shared = ((await tx.store.get(SHARED_PROFILES)) ?? []) as string[];
  await tx.store.put([...new Set([...shared, ...ids])], SHARED_PROFILES);
  await tx.done;
}

/**
 * Gives every row of a backup file its own place: two rows with one id, or an id the
 * app's addresses use ("new"), would hide or replace each other without a word, and a
 * row of a profile that is not in the file would never be shown.
 */
function untangle(b: Backup): Backup {
  const distinct = <T extends { id: string }>(rows: T[], rename: boolean): T[] => {
    const byId = new Map<string, T>();
    for (const row of rows) {
      const same = byId.get(row.id);
      const usable = !rename || (row.id !== "" && row.id !== "new");
      if (!same && usable) byId.set(row.id, row);
      else if (rename && !(same && equal(same, row))) {
        const id = uid();
        byId.set(id, { ...row, id });
      }
    }
    return [...byId.values()];
  };
  const profiles = distinct(b.profiles, false);
  const known = new Set(profiles.map((p) => p.id));
  for (const row of [...b.items, ...b.treatments]) {
    if (known.has(row.profileId)) continue;
    known.add(row.profileId);
    profiles.push({
      id: row.profileId,
      name: `#${profiles.length + 1}`,
      color: PROFILE_COLORS[profiles.length % PROFILE_COLORS.length] ?? "#0f766e",
      createdAt: b.exportedAt,
    });
  }
  return {
    ...b,
    profiles,
    items: distinct(b.items, true).map(realExpiry),
    treatments: distinct(b.treatments, true).map(completePlan),
    // A dose recorded on a day that does not exist is on no page.
    intakes: distinct(b.intakes, false).filter((i) => isDay(i.date)),
  };
}

/**
 * A plan an earlier version paused with an empty start or hour: it starts the day it was
 * created, and stays paused until someone gives the hour.
 */
function completePlan(t: Treatment): Treatment {
  const created = t.createdAt.slice(0, 10);
  return {
    ...t,
    start: t.start || (isDay(created) ? created : localDay(new Date())),
    ...(t.doses.some((d) => !d.time) ? { paused: true } : {}),
  };
}

/** An expiry as an older version may have kept it: a month means its last day, an unreal day is kept as a note. */
function realExpiry(item: Item): Item {
  const { expiry, ...rest } = item;
  if (!expiry || isDay(expiry)) return item;
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(expiry);
  if (month) {
    const last = new Date(Number(month[1]), Number(month[2]), 0).getDate();
    return { ...rest, expiry: `${expiry}-${last}` };
  }
  return { ...rest, notes: [item.notes, expiry].filter(Boolean).join(" · ") };
}

/** Same content, whatever the order of the fields. */
function equal(a: object, b: object): boolean {
  const text = (o: object) =>
    JSON.stringify(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
  return text(a) === text(b);
}

/**
 * Undoes the last restore, and only it: what it brought goes, what it replaced comes
 * back, and whatever was added, changed or deleted since stays as it is. A treatment it
 * brought stays when a dose was recorded in it since: without it, the dose is on no page.
 */
export async function undoRestore(): Promise<void> {
  const d = await db();
  const tx = d.transaction(["kv", ...PERSONAL], "readwrite");
  await atomic(tx, async () => {
    const last = (await tx.objectStore("kv").get(BEFORE_RESTORE)) as LastRestore | undefined;
    if (!last) return;
    const used = new Set<string>();
    // What someone deleted since takes what is theirs along: a profile its boxes, a treatment its doses.
    const profilesNow = new Set(await tx.objectStore("profiles").getAllKeys());
    const gone = new Set(
      last.restored.profiles.map((p) => p.id).filter((id) => !profilesNow.has(id)),
    );
    const dosesBefore = new Map(last.restored.intakes.map((i) => [i.id, i]));
    const recordedSince = new Set(
      (await tx.objectStore("intakes").getAll())
        .filter((i) => {
          const was = dosesBefore.get(i.id);
          return !was || !equal(i, was);
        })
        .map((i) => i.treatmentId),
    );
    for (const s of ["items", "treatments", "intakes", "profiles"] as const) {
      const store = tx.objectStore(s);
      const restored = new Map(last.restored[s].map((r) => [r.id, r as object]));
      const now = new Map((await store.getAll()).map((r) => [r.id, r as object]));
      const before = new Set<string>(last.before[s].map((r) => r.id));
      const treatments = new Set(await tx.objectStore("treatments").getAllKeys());
      for (const row of last.before[s]) {
        if ("profileId" in row && gone.has(row.profileId)) continue;
        if ("treatmentId" in row && !treatments.has(row.treatmentId)) continue;
        const was = restored.get(row.id);
        const is = now.get(row.id);
        if (was ? is && equal(is, was) : !is) await store.put(row as never);
      }
      for (const [id, row] of now) {
        const was = restored.get(id);
        // A profile someone still has boxes in is kept with them.
        if (before.has(id) || (s === "profiles" && used.has(id))) continue;
        if (s === "treatments" && recordedSince.has(id)) continue;
        // The one the app made because the backup had none goes too.
        const made = id === last.made && before.size > 0 && untouched(row as Profile);
        if (made || (was && equal(row, was))) await store.delete(id);
      }
      if (s === "items" || s === "treatments")
        for (const row of await tx.objectStore(s).getAll()) used.add(row.profileId);
    }
    await tx.objectStore("kv").delete(BEFORE_RESTORE);
    await tx.objectStore("kv").delete(DELETED_DOSES);
  });
  sync.changed();
}

/** Deletes everything stored on this device by the app, the AI key aside (llm-connect owns it). */
export async function wipeAll(): Promise<void> {
  const d = await db();
  const stores = [
    "kv",
    "profiles",
    "items",
    "treatments",
    "intakes",
    "datasets",
    "localMeds",
    "localCodes",
    "aiCache",
  ] as const;
  const tx = d.transaction(stores, "readwrite");
  for (const s of stores) await tx.objectStore(s).clear();
  await tx.done;
}

export async function localDataset(country: CountryId): Promise<LocalDataset | undefined> {
  // Without a database there is no local index; the published one can still be read.
  return (await db().catch(() => null))?.get("datasets", country);
}

export async function allLocalDatasets(): Promise<LocalDataset[]> {
  return (await db()).getAll("datasets");
}

export async function localMedicine(country: CountryId, id: string): Promise<Medicine | undefined> {
  return (await db()).get("localMeds", `${country}:${id}`);
}

export async function localCode(country: CountryId, code: string): Promise<string | undefined> {
  return (await db()).get("localCodes", `${country}:${code}`);
}

/** Stores a dataset imported in the browser, replacing that country's previous one. */
export async function saveLocalDataset(
  dataset: LocalDataset,
  meds: Medicine[],
  codes: Record<string, string>,
): Promise<void> {
  const d = await db();
  // One transaction: when the new index does not fit, the previous one stays.
  const tx = d.transaction(["datasets", "localMeds", "localCodes"], "readwrite");
  const range = IDBKeyRange.bound(`${dataset.country}:`, `${dataset.country}:\uffff`);
  await atomic(tx, async () => {
    await tx.objectStore("localMeds").delete(range);
    await tx.objectStore("localCodes").delete(range);
    await tx.objectStore("datasets").put(dataset);
    for (const m of meds) await tx.objectStore("localMeds").put(m, `${dataset.country}:${m.id}`);
    for (const [code, id] of Object.entries(codes))
      await tx.objectStore("localCodes").put(id, `${dataset.country}:${code}`);
  });
}

export async function removeLocalDataset(country: CountryId): Promise<void> {
  const d = await db();
  const tx = d.transaction(["datasets", "localMeds", "localCodes"], "readwrite");
  await tx.objectStore("datasets").delete(country);
  const range = IDBKeyRange.bound(`${country}:`, `${country}:\uffff`);
  await tx.objectStore("localMeds").delete(range);
  await tx.objectStore("localCodes").delete(range);
  await tx.done;
}
