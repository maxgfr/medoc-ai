/**
 * What a person entered, as the records a sync compares: a profile, a box, a treatment, and the
 * doses recorded in a treatment. The doses of one treatment are one record, always there beside it:
 * a treatment never goes from one device to another without them, as a dose already taken would
 * then look due.
 */
import { mergeJson } from "localkeep";
import { z } from "zod";
import type { RowChanges } from "../db/db";
import {
  Dose,
  Intake,
  Item,
  PROFILE_COLORS,
  Profile,
  type Rows,
  Treatment,
  untouched,
} from "../db/model";
import { intakeId } from "../reminders/schedule";

/** `profiles/<id>`, `items/<id>`, `treatments/<id>`, `intakes/<id of the treatment>`. */
export type Records = Map<string, unknown>;

/** `profileId`: whose treatment it is, when no dose tells. */
const Doses = z.object({ doses: z.array(Intake), profileId: z.string().optional() });
type Doses = z.infer<typeof Doses>;

const SCHEMAS = {
  profiles: Profile,
  items: Item,
  // An earlier version could save a dose without its hour.
  treatments: Treatment.extend({ doses: z.array(Dose.extend({ time: z.string() })) }),
  intakes: Doses,
};
type Kind = keyof typeof SCHEMAS;

const split = (key: string): [kind: string, id: string] => {
  const at = key.indexOf("/");
  return [key.slice(0, at), key.slice(at + 1)];
};
const kindOf = (key: string) => split(key)[0];
const idOf = (key: string) => split(key)[1];

export const isRecord = (key: string): boolean => Object.hasOwn(SCHEMAS, kindOf(key));

/** Same content, whatever the order of the fields. */
export function same(a: unknown, b: unknown): boolean {
  const text = (value: unknown) =>
    JSON.stringify(value, (_key, v: unknown) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
        : v,
    );
  return text(a) === text(b);
}

/** Whether this version can show it: a later one may know more countries. */
export function isReadable(key: string, value: unknown): boolean {
  if (!isRecord(key) || !SCHEMAS[kindOf(key) as Kind].safeParse(value).success) return false;
  return kindOf(key) === "intakes"
    ? (value as Doses).doses.every((d) => d.treatmentId === idOf(key))
    : (value as { id: string }).id === idOf(key);
}

/** The records without which this one is on no page. */
function needs(key: string, value: unknown): string[] {
  switch (kindOf(key)) {
    case "items":
      return [`profiles/${(value as Item).profileId}`];
    case "treatments":
      return [`profiles/${(value as Treatment).profileId}`, `intakes/${idOf(key)}`];
    case "intakes":
      return [`treatments/${idOf(key)}`];
    default:
      return [];
  }
}

/**
 * The profile the app made by itself when it opened, alone here, that nobody used nor sent: it is
 * nobody's choice, and goes when the ones of the storage come.
 */
export function idleProfiles(rows: Rows, shared: string[]): Set<string> {
  const isNew = rows.profiles.length === 1 && !rows.items.length && !rows.treatments.length;
  return new Set(
    rows.profiles.filter((p) => isNew && untouched(p) && !shared.includes(p.id)).map((p) => p.id),
  );
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

function byTreatment(intakes: Intake[]): Map<string, Intake[]> {
  const doses = new Map<string, Intake[]>();
  for (const i of intakes) {
    const others = doses.get(i.treatmentId);
    if (others) others.push(i);
    else doses.set(i.treatmentId, [i]);
  }
  return doses;
}

const dosesOf = (doses: Intake[], profileId: string | undefined): Doses =>
  doses.length || !profileId ? { doses } : { doses, profileId };

export function toRecords(rows: Rows, idle: ReadonlySet<string>): Records {
  const records: Records = new Map();
  for (const p of rows.profiles) if (!idle.has(p.id)) records.set(`profiles/${p.id}`, p);
  for (const i of rows.items) records.set(`items/${i.id}`, i);
  for (const t of rows.treatments) records.set(`treatments/${t.id}`, t);
  const doses = byTreatment(rows.intakes);
  for (const { id, profileId } of rows.treatments) {
    const recorded = (doses.get(id) ?? []).toSorted(byId);
    records.set(`intakes/${id}`, dosesOf(recorded, profileId));
  }
  return records;
}

/** What to write so that the stored rows are these records. */
export function toChanges(rows: Rows, put: Records, remove: string[]): RowChanges {
  const changes: RowChanges = {
    put: { profiles: [], items: [], treatments: [], intakes: [] },
    remove: { profiles: [], items: [], treatments: [], intakes: [] },
  };
  const doses = byTreatment(rows.intakes);
  const writeDoses = (id: string, next: Intake[]) => {
    const before = new Map((doses.get(id) ?? []).map((d) => [d.id, d]));
    changes.put.intakes.push(...next.filter((d) => !same(d, before.get(d.id))));
    // Of a treatment that comes: a dose recorded here as it was deleted stays, and is sent.
    if (!rows.treatments.some((t) => t.id === id)) return;
    for (const d of next) before.delete(d.id);
    changes.remove.intakes.push(...before.keys());
  };
  for (const [key, value] of put) {
    const kind = kindOf(key) as Kind;
    if (kind === "intakes") writeDoses(idOf(key), (value as Doses).doses);
    else changes.put[kind].push(value as never);
  }
  for (const key of remove) {
    const kind = kindOf(key) as Kind;
    if (kind === "intakes") writeDoses(idOf(key), []);
    else changes.remove[kind].push(idOf(key));
  }
  return changes;
}

/**
 * One dose recorded on two devices. Taken on one is taken: nobody must be told to take it again.
 * Otherwise the first record of it.
 */
function mergeDose(a: Intake, b: Intake): Intake {
  if (a.status !== b.status) return a.status === "taken" ? a : b;
  if (a.at !== b.at) return a.at < b.at ? a : b;
  return JSON.stringify(a) < JSON.stringify(b) ? a : b;
}

/** Two people can have recorded the same hour of one treatment, given to one by the other. */
const forPerson = (d: Intake): string =>
  `${intakeId(d.treatmentId, d.date, d.time)}:${d.profileId}`;

/** Not touched: its amount, that an earlier version did not write, may have been added (`saveTreatment`). */
function isUntouched(d: Intake, was: Intake | undefined): boolean {
  if (was?.amount !== undefined) return same(d, was);
  const { amount: _amount, unit: _unit, ...rest } = d;
  return same(d, was) || same(rest, was);
}

/** Dose by dose: each device keeps what it recorded, and what it undid stays undone. */
function mergeDoses(base: Doses | undefined, mine: Doses, theirs: Doses): Doses {
  const index = (side: Doses | undefined) => {
    const doses = new Map<string, Intake>();
    for (const d of side?.doses ?? []) {
      const key = d.id === intakeId(d.treatmentId, d.date, d.time) ? forPerson(d) : d.id;
      const other = doses.get(key);
      doses.set(key, other ? mergeDose(other, d) : d);
    }
    return doses;
  };
  const [from, here, there] = [index(base), index(mine), index(theirs)];
  const doses = new Map<string, Intake>();
  // In the same order on both devices: of two people, the first one keeps the id.
  for (const key of [...new Set([...here.keys(), ...there.keys()])].sort()) {
    const [was, a, b] = [from.get(key), here.get(key), there.get(key)];
    const left = a ?? b;
    let dose: Intake | undefined;
    if (a && b) {
      const isOnlyMine = isUntouched(b, was);
      const isOnlyTheirs = isUntouched(a, was);
      if (same(a, was)) dose = b;
      else if (same(b, was)) dose = a;
      else if (isOnlyMine !== isOnlyTheirs) dose = isOnlyMine ? a : b;
      else dose = mergeDose(a, b);
    } else if (left && !isUntouched(left, was)) dose = left;
    if (!dose) continue;
    const { id } = dose;
    doses.set(doses.has(id) ? key : id, doses.has(id) ? { ...dose, id: key } : dose);
  }
  const isGivenThere = mine.profileId !== undefined && mine.profileId === base?.profileId;
  const [first, second] = isGivenThere ? [theirs, mine] : [mine, theirs];
  return dosesOf(
    [...doses.values()].sort(byId),
    first.profileId ?? second.profileId ?? mine.doses[0]?.profileId,
  );
}

/** Field by field. `undefined` when both changed the same one: one is shown, the other set aside. */
export function mergeRecord(key: string, base: unknown, mine: unknown, theirs: unknown): unknown {
  // What this version cannot read is left alone when it comes.
  if (!isReadable(key, theirs)) return theirs;
  if (!isReadable(key, mine)) return undefined;
  const from = isReadable(key, base) ? base : undefined;
  if (kindOf(key) === "intakes")
    return mergeDoses(from as Doses | undefined, mine as Doses, theirs as Doses);
  // Given to the same person on both, each device made it: when is not something they changed.
  const [a, b] = [mine, theirs] as Partial<Treatment>[];
  const createdAt = [a?.createdAt ?? "", b?.createdAt ?? ""].sort()[0];
  const merged =
    kindOf(key) === "treatments" && !from
      ? mergeJson(from, { ...a, createdAt }, { ...b, createdAt })
      : mergeJson(from, mine, theirs);
  if (kindOf(key) === "treatments" && merged) {
    const { start, end } = merged as Treatment;
    // A first day from one device and a last one from the other: a plan that reminds of nothing.
    if (end && end < start) return undefined;
  }
  return merged;
}

/** What the panel calls it: the name of the person or of the medicine, and the last day of its doses. */
export function labelOf(key: string, value: unknown, names: ReadonlyMap<string, string>): string {
  if (kindOf(key) !== "intakes") return (value as { name: string }).name;
  const last = (value as Doses).doses.map((d) => d.date).sort();
  return [names.get(idOf(key)) ?? idOf(key), last.at(-1)].filter(Boolean).join(" · ");
}

/** What the syncs of this page leave alone, or wait for. */
export interface Pending {
  /** Came in a form this version cannot read, or needs one that did. */
  unreadable: Set<string>;
  /** Deleted here while another device changed something of theirs: left on the storage this time. */
  waiting: Set<string>;
  /** Waited for once: the next sync brings them, or nobody has them any more. */
  awaited: Set<string>;
}

export const nothingPending = (): Pending => ({
  unreadable: new Set(),
  waiting: new Set(),
  awaited: new Set(),
});

/**
 * What to write of what comes, so that everything that is kept can be seen: a box or a
 * treatment has its person, a treatment its doses. A person or a treatment deleted on one device,
 * where another one added or changed something meanwhile, is not deleted.
 *
 * `undefined` when something deleted here has to come back first: `pending.waiting` says what the
 * storage has to keep, and nothing is to be written before. When nothing else is to come (a copy
 * that is put back), `withoutDoses` is a treatment that would come back as if none was taken.
 */
export function settle(
  here: Records,
  { put, remove }: { put: Records; remove: string[] },
  { pending, canWait }: { pending: Pending; canWait: boolean },
): { put: Records; remove: string[]; isAsGiven: boolean; withoutDoses?: string } | undefined {
  const { unreadable, waiting, awaited } = pending;
  const taken: Records = new Map();
  for (const [key, value] of put)
    if (isReadable(key, value)) taken.set(key, value);
    else unreadable.add(key);
  /** What is not here yet goes where the one it needs goes. */
  const follow = (set: Set<string>) => {
    for (let more = true; more; ) {
      more = false;
      for (const [key, value] of taken)
        if (!here.has(key) && needs(key, value).some((k) => set.has(k) && !here.has(k))) {
          taken.delete(key);
          set.add(key);
          more = true;
        }
    }
  };
  follow(unreadable);

  let isAsGiven = true;
  // A treatment is of the person who recorded its doses: a version from before it was given to them
  // (an older backup, restored on one device) would hide what they took, and ask for it again.
  for (const id of new Set([...taken.keys()].map(idOf))) {
    const mine = here.get(`treatments/${id}`) as Treatment | undefined;
    const before = here.get(`intakes/${id}`) as Doses | undefined;
    if (!mine || !before) continue;
    const next = (taken.get(`treatments/${id}`) ?? mine) as Treatment;
    const { doses } = (taken.get(`intakes/${id}`) ?? before) as Doses;
    const [who, ...others] = new Set(doses.map((d) => d.profileId));
    if (who === undefined || others.length || who === next.profileId) continue;
    // Here already: an earlier version could give a treatment with its history.
    if (mine.profileId !== who && before.doses.length) continue;
    taken.set(`treatments/${id}`, mine.profileId === who ? mine : { ...next, profileId: who });
    isAsGiven = false;
  }

  const leaving = new Set(remove);
  for (let more = true; more; ) {
    more = false;
    for (const [key, value] of new Map([...here, ...taken]))
      if (!leaving.has(key))
        for (const needed of needs(key, value)) more = leaving.delete(needed) || more;
  }

  if (leaving.size !== remove.length) isAsGiven = false;
  const isThere = (key: string) => here.has(key) || taken.has(key);
  const missing = [...taken].flatMap(([key, value]) =>
    needs(key, value)
      .filter((needed) => !isThere(needed))
      .map((needed) => ({ key, value, needed })),
  );
  if (canWait) {
    const { size } = waiting;
    for (const { value, needed } of missing) {
      // Doses alone do not say more of their treatment than whose it is.
      const alone = kindOf(needed) === "treatments" ? (value as Doses) : { doses: [] };
      const people = [alone.profileId, ...alone.doses.map((d) => d.profileId)];
      for (const key of [needed, ...people.flatMap((id) => (id ? [`profiles/${id}`] : []))])
        if (!isThere(key) && !awaited.has(key)) waiting.add(key);
    }
    follow(waiting);
    if (waiting.size > size) return undefined;
  }
  let withoutDoses: string | undefined;
  for (const { key, value, needed } of missing) {
    if (waiting.has(needed) || isThere(needed)) continue;
    if (kindOf(needed) === "intakes" && !canWait) withoutDoses = (value as Treatment).name;
    // Nobody has it any more.
    if (kindOf(needed) === "profiles") {
      const count = [...here.keys(), ...taken.keys()].filter(
        (k) => kindOf(k) === "profiles",
      ).length;
      const { addedAt, createdAt } = value as Partial<Item & Treatment>;
      taken.set(needed, {
        id: idOf(needed),
        name: `#${count + 1}`,
        color: PROFILE_COLORS[count % PROFILE_COLORS.length] ?? "#0f766e",
        createdAt: addedAt ?? createdAt ?? "",
      } satisfies Profile);
      isAsGiven = false;
    } else if (kindOf(needed) === "treatments") {
      taken.delete(key);
      unreadable.add(key);
    }
  }
  // Deleted again one day, it is waited for again. But for a treatment that nobody has: its doses
  // are not asked for twice at each sync.
  for (const key of awaited) if (isThere(key) || kindOf(key) !== "treatments") awaited.delete(key);
  return {
    put: taken,
    remove: [...leaving],
    isAsGiven,
    ...(withoutDoses === undefined ? {} : { withoutDoses }),
  };
}
