/** Which doses are due on a day, and the next one to remind of. */
import type { Intake, Treatment } from "../db/model";

/** YYYY-MM-DD of a local date. */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return localDay(d);
}

/** The treatment is taken on that day: within its dates, not paused, on one of its weekdays. */
export function activeOn(t: Treatment, day: string): boolean {
  if (t.paused || day < t.start || (t.end && day > t.end)) return false;
  if (!t.days.length) return true;
  return t.days.includes(new Date(`${day}T12:00:00`).getDay());
}

export interface DueDose {
  treatment: Treatment;
  date: string;
  time: string;
  amount: string;
  unit: string;
  intake?: Intake;
  /**
   * Which one it is of the doses the treatment has at this time, when there are several (an
   * earlier version allowed it): what is recorded cannot tell them apart, so the person has to
   * change the plan.
   */
  sameTime?: { n: number; of: number };
}

/** Whether two doses of the treatment have the same time. */
export const hasSameTime = (doses: Treatment["doses"]): boolean =>
  new Set(doses.map((d) => d.time)).size < doses.length;

export const intakeId = (treatmentId: string, date: string, time: string) =>
  `${treatmentId}:${date}:${time}`;

/**
 * Where a dose is recorded. An earlier version could give a treatment to someone else with
 * its history: what the first person took keeps its place, and is not written over.
 */
export function recordId(t: Treatment, date: string, time: string, intakes: Intake[]): string {
  const id = intakeId(t.id, date, time);
  const holder = intakes.find((i) => i.id === id);
  return holder && holder.profileId !== t.profileId ? `${id}:${t.profileId}` : id;
}

/** The treatment kept for its history: nothing of it is due from that day on. */
export function stopped(t: Treatment, today: string): Treatment {
  if (t.end && t.end < today) return t;
  return t.start < today ? { ...t, end: addDays(today, -1) } : { ...t, paused: true };
}

/** A real calendar day written YYYY-MM-DD ("2026-02-31" is not one). */
export function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00`);
  return !Number.isNaN(d.getTime()) && localDay(d) === value;
}

/**
 * Every dose of the day, by time, with what was recorded for it. A dose
 * recorded at a time the treatment no longer has (it was changed, stopped or
 * paused since) stays listed: someone who took it at 08:00 must see it when the
 * 09:00 one comes. What another person recorded is never theirs. A recorded dose
 * keeps the amount it was recorded with, whatever the treatment says now.
 */
export function dosesOn(treatments: Treatment[], intakes: Intake[], day: string): DueDose[] {
  const out: DueDose[] = [];
  for (const t of treatments) {
    const recorded = intakes.filter(
      (i) => i.treatmentId === t.id && i.profileId === t.profileId && i.date === day,
    );
    const planned = activeOn(t, day) ? t.doses : [];
    for (const [i, d] of planned.entries()) {
      const intake = recorded.find((i) => i.time === d.time);
      const of = planned.filter((x) => x.time === d.time).length;
      const n = planned.slice(0, i + 1).filter((x) => x.time === d.time).length;
      out.push({
        treatment: t,
        date: day,
        time: d.time,
        ...(intake?.amount !== undefined && of === 1
          ? { amount: intake.amount, unit: intake.unit ?? "" }
          : { amount: d.amount, unit: d.unit }),
        ...(intake ? { intake } : {}),
        ...(of > 1 ? { sameTime: { n, of } } : {}),
      });
    }
    for (const intake of recorded) {
      if (planned.some((d) => d.time === intake.time)) continue;
      const { time, amount = "", unit = "" } = intake;
      out.push({ treatment: t, date: day, time, amount, unit, intake });
    }
  }
  return out.sort(
    (a, b) => a.time.localeCompare(b.time) || a.treatment.name.localeCompare(b.treatment.name),
  );
}

/**
 * When a dose is due. The night the clocks go forward, an hour that does not exist is the one
 * after it: 02:45 comes after 03:15, so doses are compared by this and not by what is written.
 */
export const doseAt = (d: Pick<DueDose, "date" | "time">): Date =>
  new Date(`${d.date}T${d.time}:00`);

/** The next dose not yet recorded, today or within a week. */
export function nextDose(
  treatments: Treatment[],
  intakes: Intake[],
  now: Date,
): (DueDose & { at: Date }) | null {
  const today = localDay(now);
  for (let i = 0; i < 8; i++) {
    const [next] = dosesOn(treatments, intakes, addDays(today, i))
      .filter((d) => !d.intake)
      .map((d) => ({ ...d, at: doseAt(d) }))
      .filter((d) => d.at.getTime() > now.getTime())
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    if (next) return next;
  }
  return null;
}

/**
 * The day a plan written now starts: the one of its next dose. A dose of this morning, planned
 * in the evening, was not missed: the first one is tomorrow's.
 */
export function startOf(t: Treatment, now: Date): string {
  const today = localDay(now);
  return nextDose([{ ...t, start: today }], [], now)?.date ?? today;
}

/** The first dose still to come of a plan being written, whatever the day it starts. */
export function firstDose(t: Treatment, now: Date): DueDose | null {
  if (!isDay(t.start)) return null;
  // From just before its first day: the search looks one week ahead.
  const before = new Date(`${t.start}T00:00:00`).getTime() - 1;
  return nextDose([t], [], new Date(Math.max(now.getTime(), before)));
}

/** Due before the treatment was written down: nobody could have recorded it at its time. */
const beforePlan = (t: Treatment, d: Pick<DueDose, "date" | "time">): boolean =>
  doseAt(d).getTime() < Date.parse(t.createdAt);

/** Late once the minute it is due in is over, unless it is from before the treatment was written down. */
export function isLate(d: DueDose, now: Date): boolean {
  return !d.intake && now.getTime() - doseAt(d).getTime() >= 60_000 && !beforePlan(d.treatment, d);
}

/** The doses whose time came after `from` and up to `to`, not recorded: the ones to remind of now. */
export function dosesBetween(
  treatments: Treatment[],
  intakes: Intake[],
  from: Date,
  to: Date,
): DueDose[] {
  const out: DueDose[] = [];
  const last = localDay(to);
  for (let day = localDay(from); day <= last; day = addDays(day, 1)) {
    for (const d of dosesOn(treatments, intakes, day)) {
      if (d.intake) continue;
      const at = doseAt(d).getTime();
      if (at > from.getTime() && at <= to.getTime()) out.push(d);
    }
  }
  return out;
}

/**
 * Share of the doses of the past days that were taken, for adherence. A dose from before the
 * treatment was written down was not missed: it counts only when it was recorded.
 */
export function adherence(
  treatments: Treatment[],
  intakes: Intake[],
  today: string,
  days = 7,
): { taken: number; due: number } {
  let due = 0;
  let taken = 0;
  for (let i = 1; i <= days; i++) {
    const day = addDays(today, -i);
    for (const t of treatments) {
      if (!activeOn(t, day)) continue;
      // By day and not by time, so changing the hour of a dose keeps the days before it.
      // By record, too: one of them never counts for two doses.
      const done = new Set(
        dosesOn([t], intakes, day).flatMap((d) =>
          d.intake?.status === "taken" ? d.intake.id : [],
        ),
      ).size;
      const planned = t.doses.filter((d) => !beforePlan(t, { date: day, time: d.time })).length;
      const counted = Math.min(done, t.doses.length);
      due += Math.max(planned, counted);
      taken += counted;
    }
  }
  return { taken, due };
}
