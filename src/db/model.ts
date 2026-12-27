/** What a person keeps on their device: profiles, their cabinet, treatments and intakes. */
import { z } from "zod";
import { CountryId } from "../../shared/schema";
import { CATALOGS } from "../i18n";
import { isDay } from "../reminders/schedule";

export const Profile = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  createdAt: z.string(),
});
export type Profile = z.infer<typeof Profile>;

/** A box in the medicine cabinet. */
export const Item = z.object({
  id: z.string(),
  profileId: z.string(),
  country: CountryId,
  medId: z.string(),
  /** The medicine's name when it was added, shown even offline. */
  name: z.string(),
  code: z.string().optional(),
  lot: z.string().optional(),
  /** YYYY-MM-DD. */
  expiry: z.string().optional(),
  serial: z.string().optional(),
  quantity: z.string().optional(),
  openedAt: z.string().optional(),
  notes: z.string().optional(),
  addedAt: z.string(),
  /** Set when the box is used up or thrown away. */
  finishedAt: z.string().optional(),
});
export type Item = z.infer<typeof Item>;

export const Dose = z.object({
  /** HH:MM, local time. */
  time: z.string().regex(/^\d{2}:\d{2}$/),
  amount: z.string(),
  unit: z.string(),
});
export type Dose = z.infer<typeof Dose>;

export const Treatment = z.object({
  id: z.string(),
  profileId: z.string(),
  country: CountryId,
  medId: z.string(),
  name: z.string(),
  itemId: z.string().optional(),
  doses: z.array(Dose),
  /** Days of the week it is taken (0 = Sunday); empty means every day. */
  days: z.array(z.number().int().min(0).max(6)),
  start: z.string(),
  end: z.string().optional(),
  notes: z.string().optional(),
  paused: z.boolean().optional(),
  createdAt: z.string(),
});
export type Treatment = z.infer<typeof Treatment>;

export const Intake = z.object({
  /** treatmentId:date:time, so a dose is recorded once. */
  id: z.string(),
  treatmentId: z.string(),
  profileId: z.string(),
  date: z.string(),
  time: z.string(),
  status: z.enum(["taken", "skipped"]),
  at: z.string(),
  /** The dose as it was planned then; missing in what an earlier version recorded. */
  amount: z.string().optional(),
  unit: z.string().optional(),
});
export type Intake = z.infer<typeof Intake>;

const day = z.string().refine(isDay);

/**
 * A plan whose dates or hours do not exist would remind of nothing: the file is refused, whole.
 * An empty start or hour is let through: an earlier version could save one, and the backups it
 * made have to open. `importBackup` completes them.
 */
const PlannedTreatment = Treatment.extend({
  start: z.literal("").or(day),
  end: day.optional(),
  doses: z.array(Dose.extend({ time: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/) })),
});

export const Backup = z.object({
  app: z.literal("medoc-ai"),
  version: z.literal(1),
  exportedAt: z.string(),
  profiles: z.array(Profile),
  items: z.array(Item),
  treatments: z.array(PlannedTreatment),
  intakes: z.array(Intake),
});
export type Backup = z.infer<typeof Backup>;

/** What a restore replaces. */
export type Rows = Pick<Backup, "profiles" | "items" | "treatments" | "intakes">;

export const PROFILE_COLORS = ["#0f766e", "#b45309", "#7c3aed", "#be123c", "#1d4ed8", "#4d7c0f"];

/** The one profile the app creates on its own, as nobody has touched it. */
export const untouched = (p: Profile): boolean =>
  p.color === PROFILE_COLORS[0] && Object.values(CATALOGS).some((c) => c.profile.me === p.name);

/** Something here was entered by a person: replacing it asks first, and can be undone. */
export const hasOwnData = (r: Omit<Rows, "intakes">): boolean =>
  r.items.length > 0 ||
  r.treatments.length > 0 ||
  r.profiles.length > 1 ||
  r.profiles.some((p) => !untouched(p));

/**
 * `now` with what was changed between `opened` and `edited`: a form writes its own changes only,
 * on top of what was stored since it opened.
 */
export function onto<T extends object>(now: T, opened: T, edited: T): T {
  const next = { ...now };
  for (const key of new Set([...Object.keys(opened), ...Object.keys(edited)]) as Set<keyof T>) {
    if (JSON.stringify(opened[key]) === JSON.stringify(edited[key])) continue;
    if (edited[key] === undefined) delete next[key];
    else next[key] = edited[key];
  }
  return next;
}

export const uid = () => crypto.randomUUID();
