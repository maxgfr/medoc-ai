import "fake-indexeddb/auto";
import { beforeEach, describe, expect, test } from "bun:test";
import type { Medicine } from "../../shared/schema";
import {
  allItems,
  allProfiles,
  allTreatments,
  deleteItem,
  deleteProfile,
  deleteTreatment,
  exportBackup,
  importBackup,
  kept,
  type LocalDataset,
  lastRestore,
  localMedicine,
  makeProfile,
  putIntake,
  putItem,
  putProfile,
  putTreatment,
  saveLocalDataset,
  saveTreatment,
  undoRestore,
  wipeAll,
} from "./db";
import { type Backup, type Item, PROFILE_COLORS, type Profile, type Treatment } from "./model";

describe("kept", () => {
  test("a write that lands is kept; one the full storage refuses is not, and never throws", async () => {
    expect(await kept(Promise.resolve())).toBe(true);
    expect(
      await kept(
        Promise.reject(new DOMException("The quota has been exceeded.", "QuotaExceededError")),
      ),
    ).toBe(false);
  });
});

const item = (id: string): Item => ({
  id,
  profileId: "p",
  country: "fr",
  medId: "1",
  name: id,
  addedAt: "2026-01-01T00:00:00Z",
});
const treatment: Treatment = {
  id: "t",
  profileId: "p",
  country: "fr",
  medId: "1",
  name: "T",
  doses: [{ time: "08:00", amount: "1", unit: "x" }],
  days: [],
  start: "2026-01-01",
  createdAt: "2026-01-01T00:00:00Z",
};
const backup = (items: Item[]): Backup => ({
  app: "medoc-ai",
  version: 1,
  exportedAt: "2026-01-02T00:00:00Z",
  profiles: [{ id: "p", name: "P", color: "#000000", createdAt: "2026-01-01T00:00:00Z" }],
  items,
  treatments: [],
  intakes: [],
});

test("a form saves its own changes only, over what was stored since it opened", async () => {
  await wipeAll();
  const box = item("a");
  await putItem({ ...box, quantity: "3" });
  await putItem({ ...box, lot: "L1" }, box);
  expect(await allItems()).toEqual([{ ...box, quantity: "3", lot: "L1" }]);
  await putTreatment({ ...treatment, paused: true });
  await saveTreatment({ ...treatment, notes: "With water" }, "2026-01-02", treatment);
  expect(await allTreatments()).toEqual([{ ...treatment, paused: true, notes: "With water" }]);
  // Deleted since: saved whole.
  await wipeAll();
  await putItem({ ...box, lot: "L1" }, box);
  expect(await allItems()).toEqual([{ ...box, lot: "L1" }]);
});

test("a backup made as another tab deletes a treatment has it with its doses, or not at all", async () => {
  const intake = {
    id: "t:2026-01-02:08:00",
    treatmentId: "t",
    profileId: "p",
    date: "2026-01-02",
    time: "08:00",
    status: "taken",
    at: "2026-01-02T08:01:00Z",
  } as const;
  await wipeAll();
  await putTreatment(treatment);
  await putIntake(intake);
  const { getAll } = IDBObjectStore.prototype;
  let deleted: Promise<void> | undefined;
  IDBObjectStore.prototype.getAll = function (this: IDBObjectStore, ...args) {
    if (this.name === "treatments") deleted ??= deleteTreatment("t");
    return getAll.apply(this, args);
  };
  try {
    const { treatments, intakes } = await exportBackup();
    expect(treatments).toEqual([treatment]);
    expect(intakes).toEqual([intake]);
  } finally {
    IDBObjectStore.prototype.getAll = getAll;
  }
  await deleted;
  expect(await allTreatments()).toEqual([]);
});

test("a box saved after its person was deleted elsewhere brings them back", async () => {
  await wipeAll();
  const [p] = backup([]).profiles as [Profile];
  await putItem(item("a"), undefined, p);
  expect(await allProfiles()).toEqual([p]);
  // Someone who is there is not written over.
  await putItem(item("b"), undefined, { ...p, name: "Before" });
  expect(await allProfiles()).toEqual([p]);
});

describe("restoring a backup", () => {
  beforeEach(wipeAll);

  test("keeps what it replaced, so it can be undone", async () => {
    await putItem(item("mine"));
    await putTreatment(treatment);
    await importBackup(backup([item("theirs")]));
    expect((await allItems()).map((i) => i.id)).toEqual(["theirs"]);
    await undoRestore();
    expect((await allItems()).map((i) => i.id)).toEqual(["mine"]);
    expect((await allTreatments()).map((t) => t.id)).toEqual(["t"]);
    expect(await lastRestore()).toBeNull();
  });

  test("undoing it keeps what was added, changed and deleted since", async () => {
    const intake = {
      id: "t:2026-01-02:08:00",
      treatmentId: "t",
      profileId: "p",
      date: "2026-01-02",
      time: "08:00",
      status: "taken",
      at: "2026-01-02T08:01:00Z",
    } as const;
    await putProfile(backup([]).profiles[0] as Profile);
    await putTreatment(treatment);
    for (const id of ["mine", "both", "dropped"]) await putItem(item(id));
    await importBackup({
      ...backup(["theirs", "edited", "both", "dropped"].map(item)),
      treatments: [treatment],
    });
    await putItem({ ...item("edited"), notes: "since" });
    await putItem({ ...item("both"), lot: "B2" });
    await putItem(item("new-box"));
    await putIntake(intake);
    await deleteItem("dropped");

    await undoRestore();
    const now = await exportBackup();
    expect(now.items.map((i) => i.id).sort()).toEqual(["both", "edited", "mine", "new-box"]);
    expect(now.items.find((i) => i.id === "both")?.lot).toBe("B2");
    expect(now.intakes).toEqual([intake]);
    expect(now.profiles.map((p) => p.id)).toEqual(["p"]);
  });

  test("undoing it keeps the treatment a dose was recorded in since, and its person", async () => {
    await putItem(item("mine"));
    await importBackup({ ...backup([]), treatments: [treatment, { ...treatment, id: "unused" }] });
    const intake = {
      id: "t:2026-01-02:08:00",
      treatmentId: "t",
      profileId: "p",
      date: "2026-01-02",
      time: "08:00",
      status: "taken",
      at: "2026-01-02T08:01:00Z",
    } as const;
    await putIntake(intake);
    await undoRestore();
    const now = await exportBackup();
    expect(now.intakes).toEqual([intake]);
    expect(now.treatments.map((t) => t.id)).toEqual(["t"]);
    expect(now.profiles.map((p) => p.id)).toEqual(["p"]);
    expect(now.items.map((i) => i.id)).toEqual(["mine"]);
  });

  test("a person deleted after the restore does not come back with its undoing", async () => {
    await putProfile(backup([]).profiles[0] as Profile);
    await putItem(item("mine"));
    await importBackup(backup([]));
    await deleteProfile("p");
    await undoRestore();
    const { items, profiles } = await exportBackup();
    expect({ items, profiles }).toEqual({ items: [], profiles: [] });
  });

  test("people without a box yet are kept too, and come back when it is undone", async () => {
    const person = (id: string, name: string): Profile => ({
      ...(backup([]).profiles[0] as Profile),
      id,
      name,
    });
    await putProfile(person("a", "Ana"));
    await putProfile(person("b", "Ben"));
    await importBackup({ ...backup([]), profiles: [] });
    expect(await allProfiles()).toEqual([]);
    expect((await lastRestore())?.profiles).toHaveLength(2);
    // The app cannot run without a person: it makes one.
    await makeProfile({ ...person("made", "Me"), color: PROFILE_COLORS[0] as string });
    await undoRestore();
    expect((await allProfiles()).map((p) => p.name).sort()).toEqual(["Ana", "Ben"]);
  });

  test("two boxes with one id, or an id the app uses itself, are all kept", async () => {
    const box = (id: string, medId: string) => ({ ...item(id), medId });
    await importBackup(
      backup([box("a", "1"), box("a", "2"), box("a", "2"), box("new", "3"), box("b", "4")]),
    );
    const items = await allItems();
    expect(items.map((i) => i.medId).sort()).toEqual(["1", "2", "2", "3", "4"]);
    expect(new Set(items.map((i) => i.id)).size).toBe(5);
    expect(items.some((i) => i.id === "new")).toBe(false);
  });

  test("a box of a profile missing from the file still has someone to be shown under", async () => {
    await importBackup({ ...backup([item("a")]), profiles: [] });
    expect((await allProfiles()).map((p) => p.id)).toEqual(["p"]);
  });

  test("impossible dates: a plan refuses the file, an expiry is kept as a note", async () => {
    const plan = (over: object) => ({ ...backup([]), treatments: [{ ...treatment, ...over }] });
    for (const bad of [
      { start: "2026-02-30" },
      { end: "2026-13-01" },
      { doses: [{ time: "25:00", amount: "1", unit: "x" }] },
    ])
      expect(await kept(importBackup(plan(bad)))).toBe(false);
    expect(await kept(importBackup(plan({})))).toBe(true);
    await importBackup(
      backup([
        { ...item("a"), expiry: "2026-02-30" },
        { ...item("b"), expiry: "2027-02" },
      ]),
    );
    const [a, b] = await allItems();
    expect([a?.expiry, a?.notes, b?.expiry]).toEqual([undefined, "2026-02-30", "2027-02-28"]);
  });

  test("a backup holding a plan an earlier version paused without a start or an hour opens", async () => {
    const blank = {
      ...treatment,
      start: "",
      doses: [{ time: "", amount: "1", unit: "x" }],
    };
    await importBackup({ ...backup([item("a")]), treatments: [blank] });
    expect(await allTreatments()).toEqual([{ ...blank, start: "2026-01-01", paused: true }]);
    expect(await allItems()).toHaveLength(1);
  });

  test("a damaged file, or a write refused halfway, changes nothing", async () => {
    await putItem(item("mine"));
    const before = await exportBackup();
    expect(await kept(importBackup({ ...backup([]), items: [{ id: 1 }] }))).toBe(false);

    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (this.name === "items") throw new DOMException("Full", "QuotaExceededError");
      return key === undefined ? put.call(this, value) : put.call(this, value, key);
    };
    try {
      expect(await kept(importBackup(backup([item("theirs")])))).toBe(false);
    } finally {
      IDBObjectStore.prototype.put = put;
    }
    expect((await exportBackup()).items).toEqual(before.items);
  });
});

test("an imported index that does not fit leaves the previous one in place", async () => {
  await wipeAll();
  const dataset = {
    country: "fr",
    manifest: {},
    search: [],
    alerts: [],
  } as unknown as LocalDataset;
  const med = (name: string) => ({ id: "1", country: "fr", name }) as Medicine;
  await saveLocalDataset(dataset, [med("old")], { a: "1" });
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    if (this.name === "localCodes") throw new DOMException("Full", "QuotaExceededError");
    return key === undefined ? put.call(this, value) : put.call(this, value, key);
  };
  try {
    expect(await kept(saveLocalDataset(dataset, [med("new")], { a: "1" }))).toBe(false);
  } finally {
    IDBObjectStore.prototype.put = put;
  }
  expect((await localMedicine("fr", "1"))?.name).toBe("old");
});
