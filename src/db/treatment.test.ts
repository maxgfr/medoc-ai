import "fake-indexeddb/auto";
import { beforeEach, expect, test } from "bun:test";
import { dosesOn, recordId } from "../reminders/schedule";
import {
  allTreatments,
  intakesOn,
  putIntake,
  putItem,
  putTreatment,
  saveTreatment,
  wipeAll,
} from "./db";
import type { Intake, Item, Treatment } from "./model";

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

test("a dose recorded in a treatment an earlier version moved does not write over the first person's", () => {
  expect(recordId(treatment, today, "08:00", [taken])).toBe(taken.id);
  expect(recordId({ ...treatment, profileId: "bob" }, today, "08:00", [taken])).toBe(
    `${taken.id}:bob`,
  );
});
