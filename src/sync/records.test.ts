import { describe, expect, test } from "bun:test";
import { type Intake, type Item, onto, type Treatment } from "../db/model";
import { isReadable, labelOf, mergeRecord } from "./records";

const box: Item = {
  id: "a",
  profileId: "p",
  country: "fr",
  medId: "1",
  name: "Doliprane",
  addedAt: "2026-01-01T00:00:00Z",
};
const plan: Treatment = {
  id: "t",
  profileId: "p",
  country: "fr",
  medId: "1",
  name: "Doliprane",
  doses: [{ time: "08:00", amount: "1", unit: "x" }],
  days: [],
  start: "2026-01-01",
  createdAt: "2026-01-01T00:00:00Z",
};
const dose = (time: string, more: Partial<Intake> = {}): Intake => ({
  id: `t:2026-01-02:${time}`,
  treatmentId: "t",
  profileId: "p",
  date: "2026-01-02",
  time,
  status: "taken",
  at: `2026-01-02T${time}:30Z`,
  amount: "1",
  unit: "x",
  ...more,
});
const doses = (...list: Intake[]) => ({ doses: list });

describe("one record changed on two devices", () => {
  test("a box and a plan keep the changes of both, field by field", () => {
    expect(
      mergeRecord("items/a", box, { ...box, lot: "L" }, { ...box, notes: "Top shelf" }),
    ).toEqual({ ...box, lot: "L", notes: "Top shelf" });
    expect(
      mergeRecord("treatments/t", plan, { ...plan, paused: true }, { ...plan, end: "2026-02-01" }),
    ).toEqual({ ...plan, paused: true, end: "2026-02-01" });
  });

  test("two plans are never mixed into a third one: one is shown, the other set aside", () => {
    const twice = { ...plan, doses: [...plan.doses, { time: "20:00", amount: "1", unit: "x" }] };
    const more = { ...plan, doses: [{ time: "08:00", amount: "2", unit: "x" }] };
    expect(mergeRecord("treatments/t", plan, twice, more)).toBeUndefined();
    // Both changes together would give a plan over before it starts.
    const later = { ...plan, start: "2026-03-01" };
    expect(
      mergeRecord("treatments/t", plan, later, { ...plan, end: "2026-02-01" }),
    ).toBeUndefined();
  });

  test("a dose taken on one device is taken, whichever comes first", () => {
    const taken = doses(dose("08:00"));
    const skipped = doses(dose("08:00", { status: "skipped", at: "2026-01-02T09:00:00Z" }));
    for (const base of [undefined, doses()]) {
      expect(mergeRecord("intakes/t", base, taken, skipped)).toEqual(taken);
      expect(mergeRecord("intakes/t", base, skipped, taken)).toEqual(taken);
    }
    // Corrected on one device only: that is what is meant.
    expect(mergeRecord("intakes/t", taken, taken, skipped)).toEqual(skipped);
  });

  test("a dose taken on both keeps its first record, the same on both", () => {
    const first = doses(dose("08:00"));
    const second = doses(dose("08:00", { at: "2026-01-02T10:00:00Z" }));
    expect(mergeRecord("intakes/t", undefined, first, second)).toEqual(first);
    expect(mergeRecord("intakes/t", undefined, second, first)).toEqual(first);
  });

  test("doses recorded and undone on each side add up", () => {
    const [a, b, c, d] = [dose("08:00"), dose("12:00"), dose("16:00"), dose("20:00")];
    expect(mergeRecord("intakes/t", doses(a, b), doses(b, c), doses(a, b, d))).toEqual(
      doses(b, c, d),
    );
  });

  test("two people's doses at one hour are two doses", () => {
    const hers = dose("08:00");
    const his = dose("08:00", { profileId: "q", at: "2026-01-02T08:05:00Z" });
    const both = doses(hers, { ...his, id: `${his.id}:q` });
    expect(mergeRecord("intakes/t", doses(), doses(hers), doses(his))).toEqual(both);
    expect(mergeRecord("intakes/t", doses(), doses(his), doses(hers))).toEqual(both);
    // Undone by him, wherever the merge had put it.
    expect(mergeRecord("intakes/t", both, doses(hers), both)).toEqual(doses(hers));
  });

  test("an undone dose stays undone when the other device only wrote down its amount", () => {
    const { amount, unit, ...old } = dose("08:00");
    const kept = dose("20:00");
    expect(
      mergeRecord(
        "intakes/t",
        doses(old, kept),
        doses(kept),
        doses({ ...old, amount, unit }, kept),
      ),
    ).toEqual(doses(kept));
  });

  test("a dose corrected on one device stays corrected when the other only wrote down its amount", () => {
    const { amount, unit, ...old } = dose("08:00");
    const filled = doses({ ...old, amount, unit });
    const skipped = doses(dose("08:00", { status: "skipped", at: "2026-01-02T09:00:00Z" }));
    expect(mergeRecord("intakes/t", doses(old), filled, skipped)).toEqual(skipped);
    expect(mergeRecord("intakes/t", doses(old), skipped, filled)).toEqual(skipped);
    expect(mergeRecord("intakes/t", doses(old), filled, doses(old))).toEqual(filled);
  });

  test("what cannot be read here never takes the place of what can", () => {
    const later = { ...box, country: "jp" };
    expect(isReadable("items/a", later)).toBe(false);
    expect(mergeRecord("items/a", box, box, later)).toBe(later);
    expect(mergeRecord("items/a", box, later, box)).toBeUndefined();
    expect(isReadable("items/b", box)).toBe(false);
    expect(isReadable("intakes/t", doses(dose("08:00", { treatmentId: "u" })))).toBe(false);
  });
});

test("the panel names the medicine, and the last day of its doses", () => {
  const names = new Map([["t", "Doliprane"]]);
  expect(labelOf("items/a", box, names)).toBe("Doliprane");
  expect(labelOf("intakes/t", doses(dose("08:00")), names)).toBe("Doliprane · 2026-01-02");
  expect(labelOf("intakes/t", doses(), names)).toBe("Doliprane");
});

test("a form writes what was changed in it, on top of what came since it opened", () => {
  const opened = { ...box, lot: "L1", notes: "Top shelf" };
  const now = { ...opened, lot: "L2", quantity: "3" };
  const edited = { ...box, lot: "L1", expiry: "2027-01-31" };
  expect(onto<Item>(now, opened, edited)).toEqual({
    ...box,
    lot: "L2",
    quantity: "3",
    expiry: "2027-01-31",
  });
});
