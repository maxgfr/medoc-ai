import "fake-indexeddb/auto";
import { beforeEach, expect, test } from "bun:test";
import { dosesOn, recordId } from "../reminders/schedule";
import {
  allItems,
  allProfiles,
  allTreatments,
  deleteIntake,
  deleteProfile,
  deleteTreatment,
  forgetDeletedDoses,
  getKv,
  intakesOn,
  putIntake,
  putItem,
  putProfile,
  putTreatment,
  saveTreatment,
  setKv,
  wipeAll,
} from "./db";
import type { Intake, Item, Profile, Treatment } from "./model";

const treatment: Treatment = {
  id: "t",
  profileId: "alice",
  country: "fr",
  medId: "1",
  name: "T",
  doses: [{ time: "08:00", amount: "1", unit: "x" }],
  days: [],
  start: "2026-10-01",
  createdAt: "2026-10-01T00:00:00Z",
};
const taken: Intake = {
  id: "t:2026-10-15:08:00",
  treatmentId: "t",
  profileId: "alice",
  date: "2026-10-15",
  time: "08:00",
  status: "taken",
  at: "2026-10-15T08:00:00Z",
};
const today = "2026-10-15";
const seenBy = async (profileId: string) =>
  dosesOn(
    (await allTreatments()).filter((t) => t.profileId === profileId),
    await intakesOn(today),
    today,
  ).map((d) => [d.time, d.intake?.status]);

beforeEach(wipeAll);

test("a treatment given to someone else leaves its history with the person who took it", async () => {
  await putTreatment(treatment);
  await putIntake(taken);
  await saveTreatment({ ...treatment, profileId: "bob" }, today);

  expect(await seenBy("alice")).toEqual([["08:00", "taken"]]);
  expect(await seenBy("bob")).toEqual([["08:00", undefined]]);
  const all = await allTreatments();
  // Nothing is due for her any more; he starts from today.
  expect(all.find((t) => t.profileId === "alice")).toMatchObject({ id: "t", end: "2026-10-14" });
  expect(all.find((t) => t.profileId === "bob")).toMatchObject({ start: today });
  expect(all).toHaveLength(2);
});

test("a treatment nobody recorded anything of is only moved", async () => {
  await putTreatment(treatment);
  await saveTreatment({ ...treatment, profileId: "bob" }, today);
  expect(await allTreatments()).toEqual([{ ...treatment, profileId: "bob" }]);
});

test("a treatment given to someone else does not go on using the first person's box", async () => {
  const box = (id: string, profileId: string) => putItem({ id, profileId } as Item);
  await box("hers", "alice");
  await box("his", "bob");
  const boxOf = async () => (await allTreatments()).find((t) => t.profileId === "bob")?.itemId;
  const given = { ...treatment, itemId: "hers", profileId: "bob" };

  await putTreatment({ ...treatment, itemId: "hers" });
  await saveTreatment(given, today);
  expect(await boxOf()).toBeUndefined();

  // The same when she had recorded a dose, and it becomes a new treatment.
  await putTreatment({ ...treatment, itemId: "hers" });
  await putIntake(taken);
  await saveTreatment(given, today);
  expect(await boxOf()).toBeUndefined();
  expect((await allTreatments()).find((t) => t.profileId === "alice")?.itemId).toBe("hers");

  // One of his own, chosen in the same form, stays.
  await wipeAll();
  await box("his", "bob");
  await putTreatment({ ...treatment, itemId: "hers" });
  await saveTreatment({ ...given, itemId: "his" }, today);
  expect(await boxOf()).toBe("his");
});

test("changing a dose does not change what was recorded before", async () => {
  const seen = async () =>
    dosesOn(await allTreatments(), await intakesOn(today), today).map((d) => [
      d.time,
      d.amount,
      d.unit,
    ]);
  const plan = (amount: string, time = "08:00") => ({
    ...treatment,
    doses: [{ time, amount, unit: "x" }],
  });
  await putTreatment(plan("1"));
  // Recorded by an earlier version, without the amount.
  await putIntake(taken);
  await saveTreatment(plan("2"), today);
  expect(await seen()).toEqual([["08:00", "1", "x"]]);
  // Recorded now, with it.
  await putIntake({ ...taken, amount: "2", unit: "x" });
  await saveTreatment(plan("3"), today);
  expect(await seen()).toEqual([["08:00", "2", "x"]]);
  // At an hour the plan no longer has, too.
  await saveTreatment(plan("3", "09:00"), today);
  expect(await seen()).toEqual([
    ["08:00", "2", "x"],
    ["09:00", "3", "x"],
  ]);
});

test("a dose recorded in another window meanwhile is not written over", async () => {
  await putTreatment(treatment);
  const statusNow = async () => (await intakesOn(today))[0]?.status;
  const skipped = { ...taken, status: "skipped", at: "2026-10-15T08:00:05Z" } as const;
  // Both windows showed it as not recorded.
  await putIntake(taken, null);
  await putIntake(skipped, null);
  expect(await statusNow()).toBe("taken");
  // Nor undone by a window that shows another record.
  await deleteIntake(taken.id, skipped);
  expect(await statusNow()).toBe("taken");
  await deleteIntake(taken.id, taken);
  expect(await statusNow()).toBeUndefined();
  // Taken in one of them is taken.
  await putIntake(skipped, null);
  await putIntake(taken, null);
  expect(await statusNow()).toBe("taken");
});

test("a form does not write over hours, or make impossible dates of, a plan changed meanwhile", async () => {
  await putTreatment(treatment);
  const evening = { time: "20:00", amount: "1", unit: "x" };
  const now = { ...treatment, doses: [...treatment.doses, evening], start: "2026-11-01" };
  await putTreatment(now);
  const more = { ...treatment, doses: [{ time: "08:00", amount: "2", unit: "x" }] };
  expect(await saveTreatment(more, today, treatment)).toBe(false);
  const over = { ...treatment, end: "2026-10-20" };
  expect(await saveTreatment(over, today, treatment)).toBe(false);
  expect(await allTreatments()).toEqual([now]);
  // What was not changed on both sides is saved.
  expect(await saveTreatment({ ...treatment, notes: "with water" }, today, treatment)).toBe(true);
  expect(await allTreatments()).toEqual([{ ...now, notes: "with water" }]);
});

test("a treatment deleted elsewhere and saved again has its doses", async () => {
  const edited = { ...treatment, notes: "with water" };
  expect(await saveTreatment(edited, today, treatment, { doses: [taken] })).toBe(true);
  expect(await seenBy("alice")).toEqual([["08:00", "taken"]]);
  // Given to someone else in the same form, too.
  await wipeAll();
  await saveTreatment({ ...edited, profileId: "bob" }, today, treatment, { doses: [taken] });
  expect(await seenBy("alice")).toEqual([["08:00", "taken"]]);
  expect(await seenBy("bob")).toEqual([["08:00", undefined]]);
});

const alice: Profile = { id: "alice", name: "Alice", color: "#b45309", createdAt: "2026-01-01" };

test("a treatment deleted elsewhere comes back with the doses it had then, not those the form saw", async () => {
  const edited = { ...treatment, notes: "with water" };
  // Undone, then deleted, in the other window.
  await putTreatment(treatment);
  await putIntake(taken);
  await deleteIntake(taken.id);
  await deleteTreatment("t");
  await saveTreatment(edited, today, treatment, { doses: [taken] });
  expect(await seenBy("alice")).toEqual([["08:00", undefined]]);
  // Recorded, then deleted with its person.
  await putProfile(alice);
  await putIntake(taken);
  await deleteProfile("alice");
  expect(await allTreatments()).toEqual([]);
  await saveTreatment(edited, today, treatment, { person: alice, doses: [] });
  expect(await seenBy("alice")).toEqual([["08:00", "taken"]]);
  expect(await allProfiles()).toEqual([alice]);
  // They are forgotten after a day.
  const { now } = Date;
  Date.now = () => now() + 25 * 3600_000;
  await deleteTreatment("other");
  Date.now = now;
  expect(Object.keys((await getKv<object>("deletedDoses")) ?? {})).toEqual(["other"]);
});

test("a box given to someone else in another window does not bring its first person back", async () => {
  const box = { id: "a", profileId: "alice", name: "Box" } as Item;
  await putItem({ ...box, profileId: "bob" });
  await putItem({ ...box, notes: "Top shelf" }, box, alice);
  expect(await allItems()).toEqual([{ ...box, profileId: "bob", notes: "Top shelf" }]);
  expect(await allProfiles()).toEqual([]);
  // Nor does a treatment.
  await putTreatment({ ...treatment, profileId: "bob" });
  await saveTreatment({ ...treatment, notes: "x" }, today, treatment, { person: alice });
  expect(await allProfiles()).toEqual([]);
});

test("a dose recorded in a treatment an earlier version moved does not write over the first person's", () => {
  expect(recordId(treatment, today, "08:00", [taken])).toBe(taken.id);
  expect(recordId({ ...treatment, profileId: "bob" }, today, "08:00", [taken])).toBe(
    `${taken.id}:bob`,
  );
});

test("the doses of a deleted treatment are gone from the device a day later", async () => {
  const old = { at: Date.now() - 25 * 3600_000, doses: [taken] };
  const recent = { at: Date.now(), doses: [] };
  await setKv("deletedDoses", { old, recent });
  await forgetDeletedDoses();
  expect(await getKv<object>("deletedDoses")).toEqual({ recent });
  await setKv("deletedDoses", { old });
  await forgetDeletedDoses();
  expect(await getKv("deletedDoses")).toBeUndefined();
});
