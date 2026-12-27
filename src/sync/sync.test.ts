/**
 * This device, with its real database, and another one that only holds records, on one storage in
 * memory: what localkeep really asks of the adapter.
 */
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { beforeEach, expect, mock, test } from "bun:test";
import type { Adapter, Keep } from "localkeep";
import * as localkeep from "localkeep";
import {
  allItems,
  allProfiles,
  allTreatments,
  deleteIntake,
  deleteItem,
  deleteProfile,
  deleteTreatment,
  exportBackup,
  getKv,
  historyOf,
  importBackup,
  lastRestore,
  putIntake,
  putItem,
  putProfile,
  putTreatment,
  saveTreatment,
  setKv,
  undoRestore,
  wipeAll,
} from "../db/db";
import {
  type Backup,
  type Intake,
  type Item,
  PROFILE_COLORS,
  type Profile,
  type Treatment,
} from "../db/model";
import { dosesOn } from "../reminders/schedule";

const files = new Map<string, { content: string; sha: string }>();
let version = 0;
async function storage(url: string, { method = "GET", body }: RequestInit): Promise<Response> {
  const path = decodeURIComponent(new URL(url).pathname);
  if (!path.includes("/contents/"))
    return Response.json({ private: true, permissions: { push: true } });
  const file = files.get(path);
  if (method === "GET")
    return file
      ? Response.json({ type: "file", size: file.content.length, encoding: "base64", ...file })
      : Response.json({}, { status: 404 });
  const { sha, content } = JSON.parse(String(body)) as { sha?: string; content: string };
  if (sha !== file?.sha) return Response.json({}, { status: 409 });
  if (method === "DELETE") files.delete(path);
  else {
    version += 1;
    files.set(path, { content, sha: `v${version}` });
  }
  return Response.json({});
}

function locks() {
  const last = new Map<string, Promise<unknown>>();
  return {
    request(name: string, _options: unknown, work: (lock: unknown) => unknown) {
      const run = () => work({ name });
      const turn = (last.get(name) ?? Promise.resolve()).then(run, run);
      last.set(name, turn);
      return turn;
    },
  } as unknown as LockManager;
}
Object.defineProperty(navigator, "locks", { value: locks(), configurable: true });
Object.defineProperty(globalThis, "document", {
  value: Object.assign(new EventTarget(), { documentElement: { lang: "en-GB" } }),
  configurable: true,
});
Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
const settings = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => settings.get(key) ?? null,
    setItem: (key: string, value: string) => void settings.set(key, value),
    removeItem: (key: string) => void settings.delete(key),
  },
  configurable: true,
});

// As it is before the module is replaced below.
const real = { ...localkeep };
const makeKeep = (adapter: Adapter, indexedDB: IDBFactory): Keep =>
  real.createKeep(
    { adapter },
    // Straight to the storage, and only when asked.
    {
      indexedDB,
      locks: locks(),
      channel: undefined,
      fetch: ((url: string, init: RequestInit) => storage(url, init)) as typeof fetch,
      rest: async () => {},
      later: () => () => {},
    },
  );
mock.module("localkeep", () => ({
  ...real,
  createKeep: ({ adapter }: { adapter: Adapter }) => makeKeep(adapter, indexedDB),
}));
const { keep } = await import("./sync");
const { mergeRecord } = await import("./records");

/** The other device: an app that only holds records. */
const phone = new Map<string, unknown>();
let phoneKeep: Keep;

const TARGET = { kind: "github", repo: "me/data", token: "T" } as const;
/** Until nobody has anything more to say: a sync may ask for another one. */
async function sync() {
  for (let i = 0; i < 2; i++) {
    for (const device of [keep, phoneKeep]) {
      for (const _ of [1, 2]) {
        const done = await device.sync();
        expect(done).toMatchObject({ status: "done" });
      }
    }
  }
}

beforeEach(async () => {
  await keep.forget();
  await wipeAll();
  files.clear();
  phone.clear();
  phoneKeep = makeKeep(
    {
      app: "medoc-ai",
      schema: 1,
      merge: mergeRecord,
      read: () => new Map(phone),
      apply({ put, remove }) {
        for (const [key, value] of put) phone.set(key, value);
        for (const key of remove) phone.delete(key);
      },
    },
    new IDBFactory(),
  );
});

async function connect(first: "here" | "phone" = "here") {
  const [a, b] = first === "here" ? [keep, phoneKeep] : [phoneKeep, keep];
  expect(await a.configure(TARGET)).toMatchObject({ status: "done" });
  const { useSetupCode: join } = b;
  expect(await join(await a.setupCode())).toMatchObject({ status: "done" });
  await sync();
}

const person = (id: string, name = id): Profile => ({
  id,
  name,
  color: PROFILE_COLORS[1] as string,
  createdAt: "2026-01-01T00:00:00Z",
});
/** The one the app makes when it opens. */
const me = (id: string): Profile => ({
  ...person(id, "Me"),
  color: PROFILE_COLORS[0] as string,
});
const box = (id: string, profileId = "p", more: Partial<Item> = {}): Item => ({
  id,
  profileId,
  country: "fr",
  medId: "1",
  name: `Box ${id}`,
  addedAt: "2026-01-01T00:00:00Z",
  ...more,
});
const plan = (id = "t", profileId = "p"): Treatment => ({
  id,
  profileId,
  country: "fr",
  medId: "1",
  name: `Plan ${id}`,
  doses: [{ time: "08:00", amount: "1", unit: "x" }],
  days: [],
  start: "2026-01-01",
  createdAt: "2026-01-01T00:00:00Z",
});
const dose = (date: string, status: Intake["status"] = "taken", treatmentId = "t"): Intake => ({
  id: `${treatmentId}:${date}:08:00`,
  treatmentId,
  profileId: "p",
  date,
  time: "08:00",
  status,
  at: `${date}T08:01:00Z`,
  amount: "1",
  unit: "x",
});
const doses = (...list: Intake[]) => ({ doses: list });
const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();
const stored = async () => (({ exportedAt, ...rows }: Backup) => rows)(await exportBackup());

/** A person, a box, and a plan with a dose taken on the first of the month. */
async function fill() {
  await putProfile(person("p"));
  await putItem(box("a"));
  await putTreatment(plan());
  await putIntake(dose("2026-01-01"));
}

test("the other device gets all of it, and nothing changes here", async () => {
  await fill();
  const before = await stored();
  await connect();
  expect([...phone.keys()].sort()).toEqual(["intakes/t", "items/a", "profiles/p", "treatments/t"]);
  expect(await stored()).toEqual(before);
  phone.set("intakes/t", doses(dose("2026-01-01"), dose("2026-01-02")));
  phone.set("items/a", box("a", "p", { quantity: "3" }));
  await sync();
  expect(ids((await stored()).intakes)).toEqual(["t:2026-01-01:08:00", "t:2026-01-02:08:00"]);
  expect((await allItems())[0]?.quantity).toBe("3");
});

test("an undone dose is undone everywhere, and the others stay", async () => {
  await fill();
  await putIntake(dose("2026-01-02"));
  await connect();
  await deleteIntake("t:2026-01-02:08:00");
  phone.set("intakes/t", doses(dose("2026-01-01"), dose("2026-01-02"), dose("2026-01-03")));
  await sync();
  expect(ids((await stored()).intakes)).toEqual(["t:2026-01-01:08:00", "t:2026-01-03:08:00"]);
  expect(phone.get("intakes/t")).toEqual(doses(dose("2026-01-01"), dose("2026-01-03")));
});

test("the default profile that nobody used is not sent, and gives way to the ones that come", async () => {
  await putProfile(me("empty"));
  await setKv("activeProfile", "empty");
  phone.set("profiles/p", me("p"));
  phone.set("items/a", box("a"));
  await connect("phone");
  expect(ids(await allProfiles())).toEqual(["p"]);
  expect([...phone.keys()].sort()).toEqual(["items/a", "profiles/p"]);

  // Emptied, it is no longer the app's own: it stays, and deleted it does not come back.
  await deleteItem("a");
  await sync();
  phone.set("profiles/lea", person("lea"));
  await sync();
  expect(ids(await allProfiles())).toEqual(["lea", "p"]);
  await deleteProfile("p");
  await sync();
  expect(ids(await allProfiles())).toEqual(["lea"]);
  expect([...phone.keys()]).toEqual(["profiles/lea"]);
});

test("the default profile comes back with the box that was being filled in for them", async () => {
  await putProfile(me("empty"));
  phone.set("profiles/p", me("p"));
  await connect("phone");
  expect(ids(await allProfiles())).toEqual(["p"]);
  await putItem(box("typed", "empty"), undefined, me("empty"));
  await sync();
  expect(ids(await allProfiles())).toEqual(["empty", "p"]);
  expect(phone.has("profiles/empty")).toBe(true);
  expect(phone.has("items/typed")).toBe(true);
});

test("a treatment deleted there stays with all its doses when one was recorded here", async () => {
  await fill();
  await connect();
  phone.delete("treatments/t");
  phone.delete("intakes/t");
  await putIntake(dose("2026-01-02"));
  await sync();
  for (const rows of [
    (await stored()).intakes,
    (phone.get("intakes/t") as { doses: Intake[] }).doses,
  ])
    expect(ids(rows)).toEqual(["t:2026-01-01:08:00", "t:2026-01-02:08:00"]);
  expect(ids(await allTreatments())).toEqual(["t"]);
  expect(phone.has("treatments/t")).toBe(true);
});

test("a treatment deleted there stays with all its doses when its plan was changed here", async () => {
  await fill();
  await connect();
  phone.delete("treatments/t");
  phone.delete("intakes/t");
  await putTreatment({ ...plan(), notes: "with water" });
  await sync();
  expect(ids((await stored()).intakes)).toEqual(["t:2026-01-01:08:00"]);
  expect(phone.get("intakes/t")).toEqual(doses(dose("2026-01-01")));
});

test("a treatment deleted here comes back with all its doses when one was recorded there", async () => {
  await fill();
  await connect();
  await deleteTreatment("t");
  phone.set("intakes/t", doses(dose("2026-01-01"), dose("2026-01-02")));
  expect(await phoneKeep.sync()).toMatchObject({ status: "done" });
  await sync();
  expect(ids(await allTreatments())).toEqual(["t"]);
  expect(ids((await stored()).intakes)).toEqual(["t:2026-01-01:08:00", "t:2026-01-02:08:00"]);
});

test("a treatment deleted here comes back with all its doses when its plan was changed there", async () => {
  await fill();
  await connect();
  await deleteTreatment("t");
  phone.set("treatments/t", { ...plan(), notes: "with water" });
  expect(await phoneKeep.sync()).toMatchObject({ status: "done" });
  await sync();
  expect((await allTreatments())[0]?.notes).toBe("with water");
  expect(ids((await stored()).intakes)).toEqual(["t:2026-01-01:08:00"]);
  expect(phone.get("intakes/t")).toEqual(doses(dose("2026-01-01")));
});

test("a person deleted on one side stays with the box added for them on the other", async () => {
  await putProfile(person("p"));
  await putProfile(person("q"));
  await connect();
  phone.delete("profiles/p");
  await putItem(box("new"));
  await sync();
  expect(ids(await allProfiles())).toEqual(["p", "q"]);
  expect(phone.get("profiles/p")).toEqual(person("p"));

  await deleteProfile("q");
  phone.set("items/theirs", box("theirs", "q"));
  expect(await phoneKeep.sync()).toMatchObject({ status: "done" });
  await sync();
  expect(ids(await allProfiles())).toEqual(["p", "q"]);
  expect(ids(await allItems())).toEqual(["new", "theirs"]);
  expect(phone.get("profiles/q")).toEqual(person("q"));
});

test("a box whose person nobody has any more is shown under a new one", async () => {
  await putProfile(person("p"));
  phone.set("items/a", box("a", "gone"));
  await connect();
  await sync();
  expect(ids(await allProfiles())).toEqual(["gone", "p"]);
  expect(phone.get("profiles/gone")).toMatchObject({ id: "gone", name: "#2" });
});

test("both people of two devices that had data each are kept", async () => {
  await fill();
  phone.set("profiles/x", person("x"));
  phone.set("items/b", box("b", "x"));
  await connect();
  expect(ids(await allProfiles())).toEqual(["p", "x"]);
  expect(ids(await allItems())).toEqual(["a", "b"]);
  expect(phone.size).toBe(6);
});

test("a treatment deleted while it was being edited is deleted, and saving it brings all of it back", async () => {
  await fill();
  await connect();
  const history = await historyOf("t");
  for (const key of [...phone.keys()]) phone.delete(key);
  phone.set("profiles/q", person("q"));
  expect(await phoneKeep.sync()).toMatchObject({ status: "done" });
  await sync();
  expect(await allTreatments()).toEqual([]);
  expect([...phone.keys()]).toEqual(["profiles/q"]);
  await saveTreatment({ ...plan(), notes: "with water" }, "2026-01-05", plan(), {
    person: person("p"),
    doses: history ?? [],
  });
  await sync();
  expect(ids(await allTreatments())).toEqual(["t"]);
  expect(ids((await stored()).intakes)).toEqual(["t:2026-01-01:08:00"]);
  expect(ids(await allProfiles())).toEqual(["p", "q"]);
  expect(await allItems()).toEqual([]);
  expect(phone.has("treatments/t") && phone.has("intakes/t") && phone.has("profiles/p")).toBe(true);
});

test("what a later version keeps is left alone, and comes once it can be read", async () => {
  await fill();
  await connect();
  const later = { ...box("z"), country: "jp" };
  phone.set("items/z", later);
  phone.set("treatments/u", { ...plan("u"), country: "jp" });
  phone.set("intakes/u", doses(dose("2026-01-01", "taken", "u")));
  await sync();
  await sync();
  expect(ids(await allItems())).toEqual(["a"]);
  expect(ids(await allTreatments())).toEqual(["t"]);
  expect(phone.get("items/z")).toEqual(later);
  expect(phone.has("intakes/u")).toBe(true);
  phone.set("items/z", box("z"));
  phone.set("treatments/u", plan("u"));
  await sync();
  expect(ids(await allItems())).toEqual(["a", "z"]);
  expect(ids(await allTreatments())).toEqual(["t", "u"]);
  expect((await stored()).intakes).toHaveLength(2);
});

test("a plan an earlier version saved without its hour goes to the other device", async () => {
  await putProfile(person("p"));
  await putTreatment({ ...plan(), start: "", doses: [{ time: "", amount: "1", unit: "x" }] });
  phone.set("profiles/p", person("p"));
  await connect("phone");
  expect(phone.has("treatments/t")).toBe(true);
  phone.set("treatments/t", { ...(phone.get("treatments/t") as Treatment), notes: "ask" });
  await sync();
  expect((await allTreatments())[0]?.notes).toBe("ask");
});

test("a dose recorded here as its treatment was being deleted comes back with it", async () => {
  await fill();
  await connect();
  phone.delete("treatments/t");
  phone.delete("intakes/t");
  await sync();
  await putIntake(dose("2026-01-03"));
  phone.set("treatments/t", plan());
  phone.set("intakes/t", doses(dose("2026-01-01")));
  await sync();
  await sync();
  expect(phone.get("intakes/t")).toEqual(doses(dose("2026-01-01"), dose("2026-01-03")));
});

test("a treatment given to someone else goes there as the two it became", async () => {
  await fill();
  await putProfile(person("q"));
  await connect();
  await saveTreatment({ ...plan(), profileId: "q" }, "2026-01-05", plan());
  await sync();
  const plans = [...phone].filter(([key]) => key.startsWith("treatments/"));
  expect(plans.map(([, value]) => (value as Treatment).profileId).sort()).toEqual(["p", "q"]);
  expect(phone.get("intakes/t")).toEqual(doses(dose("2026-01-01")));
});

test("a treatment without history given to someone else mixes up nobody's doses", async () => {
  await putProfile(person("p"));
  await putProfile(person("q"));
  await putTreatment(plan());
  await connect();
  await saveTreatment({ ...plan(), profileId: "q" }, "2026-01-05", plan());
  const his = (await allTreatments()).find((t) => t.profileId === "q")?.id ?? "";
  await putIntake({ ...dose("2026-01-05", "taken", his), profileId: "q" });
  // Offline, the other device recorded hers just before.
  phone.set("intakes/t", doses({ ...dose("2026-01-05"), at: "2026-01-05T08:00:00Z" }));
  await sync();
  const { treatments, intakes } = await stored();
  for (const who of ["p", "q"]) {
    const mine = treatments.filter((t) => t.profileId === who);
    expect(dosesOn(mine, intakes, "2026-01-05").map((d) => d.intake?.profileId)).toEqual([who]);
  }
  // She has nothing more to take.
  const hers = treatments.filter((t) => t.profileId === "p");
  expect(dosesOn(hers, intakes, "2026-01-06")).toEqual([]);
});

test("a treatment given to the same person on both devices is asked for once", async () => {
  await putProfile(person("p"));
  await putProfile(person("q"));
  await putTreatment(plan());
  await connect();
  await saveTreatment({ ...plan(), profileId: "q" }, "2026-01-05", plan());
  // The other device did the same a little later, and recorded his dose.
  for (const t of await allTreatments())
    phone.set(`treatments/${t.id}`, t.id === "t" ? t : { ...t, createdAt: "2027-01-01T00:00:00Z" });
  const his = (await allTreatments()).find((t) => t.profileId === "q")?.id ?? "";
  const taken = { ...dose("2026-01-05", "taken", his), profileId: "q" };
  phone.set(`intakes/${his}`, doses(taken));
  await sync();
  const { treatments, intakes } = await stored();
  const mine = treatments.filter((t) => t.profileId === "q");
  expect(dosesOn(mine, intakes, "2026-01-05").map((d) => d.intake?.status)).toEqual(["taken"]);
  expect(keep.state.aside).toEqual([]);
  expect(phone.size).toBe(6);
});

/** What each device has of the treatment: whose it is, and the day's dose as that person sees it. */
async function seen() {
  const { treatments, intakes } = await stored();
  const there = phone.get("treatments/t") as Treatment;
  const recorded = (phone.get("intakes/t") as { doses: Intake[] }).doses;
  return [
    [treatments[0]?.profileId, dosesOn(treatments, intakes, "2026-01-05")[0]?.intake?.status],
    [there.profileId, dosesOn([there], recorded, "2026-01-05")[0]?.intake?.status],
  ];
}

test("an older backup restored here does not take back a treatment, with the dose just taken", async () => {
  await putProfile(person("p"));
  await putProfile(person("q"));
  await putTreatment(plan());
  const backup = await exportBackup();
  // Nothing recorded, and no sync yet: it is moved as it is.
  await saveTreatment({ ...plan(), profileId: "q" }, "2026-01-05", plan());
  await connect();
  await importBackup(backup);
  phone.set("intakes/t", doses({ ...dose("2026-01-05"), profileId: "q" }));
  expect(await phoneKeep.sync()).toMatchObject({ status: "done" });
  await sync();
  expect(await seen()).toEqual([
    ["q", "taken"],
    ["q", "taken"],
  ]);
});

test("nor does one that was restored on another device", async () => {
  await putProfile(person("p"));
  await putProfile(person("q"));
  await putTreatment({ ...plan(), profileId: "q" });
  await connect();
  phone.set("treatments/t", plan());
  expect(await phoneKeep.sync()).toMatchObject({ status: "done" });
  await putIntake({ ...dose("2026-01-05"), profileId: "q" });
  await sync();
  expect(await seen()).toEqual([
    ["q", "taken"],
    ["q", "taken"],
  ]);
});

test("a person deleted here keeps their name when their only dose was undone there", async () => {
  await fill();
  await putProfile(person("q"));
  await connect();
  await deleteProfile("p");
  // As the app writes it.
  phone.set("intakes/t", { doses: [], profileId: "p" });
  expect(await phoneKeep.sync()).toMatchObject({ status: "done" });
  await sync();
  expect((await allProfiles()).find((p) => p.id === "p")?.name).toBe("p");
  expect(phone.get("profiles/p")).toEqual(person("p"));
  expect(ids(await allTreatments())).toEqual(["t"]);
  expect((await stored()).intakes).toEqual([]);
});

test("a treatment says whose it is while none of its doses does", async () => {
  await fill();
  await connect();
  await deleteIntake("t:2026-01-01:08:00");
  await sync();
  expect(phone.get("intakes/t")).toEqual({ doses: [], profileId: "p" });
});

test("a default profile whose boxes went to someone else stays", async () => {
  await putProfile(me("me"));
  await putProfile(person("bob"));
  await putItem(box("a", "bob"));
  await setKv("activeProfile", "me");
  await connect();
  phone.set("profiles/bob", person("bob", "Robert"));
  await sync();
  expect(ids(await allProfiles())).toEqual(["bob", "me"]);
  expect(phone.has("profiles/me")).toBe(true);
});

test("a person deleted here with a treatment keeps their name when a dose was recorded there", async () => {
  await fill();
  await putProfile(person("q"));
  await connect();
  await deleteProfile("p");
  phone.set("intakes/t", doses(dose("2026-01-01"), dose("2026-01-02")));
  expect(await phoneKeep.sync()).toMatchObject({ status: "done" });
  await sync();
  expect((await allProfiles()).find((p) => p.id === "p")?.name).toBe("p");
  expect(phone.get("profiles/p")).toEqual(person("p"));
  expect((await stored()).intakes).toHaveLength(2);
});

test("a person deleted there after their last box was moved is deleted", async () => {
  await putProfile(person("p"));
  await putProfile(person("q"));
  await putItem(box("a"));
  await connect();
  phone.set("items/a", box("a", "q"));
  phone.delete("profiles/p");
  await sync();
  expect(ids(await allProfiles())).toEqual(["q"]);
  expect((await allItems())[0]?.profileId).toBe("q");
  expect(phone.has("profiles/p")).toBe(false);
});

test("a copy of a treatment without its doses does not bring it back as if none was taken", async () => {
  await fill();
  await connect();
  phone.set("treatments/t", { ...plan(), notes: "with water" });
  await sync();
  await deleteTreatment("t");
  await sync();
  const copy = keep.state.copies.find((c) => c.labels.includes("Plan t"));
  expect(copy).toBeDefined();
  await expect(keep.restoreCopy(copy?.id ?? "")).rejects.toThrow("Plan t: the doses recorded");
  expect(await allTreatments()).toEqual([]);
});

test("a backup restored on a new device that shares the storage can be undone", async () => {
  await putProfile(me("empty"));
  phone.set("profiles/p", person("p"));
  phone.set("items/a", box("a"));
  await connect("phone");
  await deleteItem("a");
  await deleteProfile("p");
  await putProfile(me("alone"));
  await importBackup({ ...(await exportBackup()), items: [box("old", "alone")] });
  expect(await lastRestore()).not.toBeNull();
  await undoRestore();
  expect(await allItems()).toEqual([]);
});

test("undoing a restore leaves the person another device brought since", async () => {
  await fill();
  await connect();
  await importBackup({ ...(await exportBackup()), items: [] });
  phone.set("profiles/theirs", me("theirs"));
  await sync();
  await undoRestore();
  await sync();
  expect(ids(await allProfiles())).toEqual(["p", "theirs"]);
  expect(phone.has("profiles/theirs")).toBe(true);
});

test("a restored backup replaces what the others have, and undoing it brings theirs back", async () => {
  await fill();
  await connect();
  await importBackup({
    app: "medoc-ai",
    version: 1,
    exportedAt: "2026-01-02T00:00:00Z",
    profiles: [person("p")],
    items: [box("old")],
    treatments: [],
    intakes: [],
  });
  await sync();
  expect([...phone.keys()].sort()).toEqual(["items/old", "profiles/p"]);
  phone.set("items/since", box("since"));
  await sync();
  await undoRestore();
  await sync();
  expect(ids(await allItems())).toEqual(["a", "since"]);
  expect([...phone.keys()].sort()).toEqual([
    "intakes/t",
    "items/a",
    "items/since",
    "profiles/p",
    "treatments/t",
  ]);
  expect(phone.get("intakes/t")).toEqual(doses(dose("2026-01-01")));
});

test("a treatment that a sync deleted here is put back with its doses from its copy", async () => {
  await fill();
  await connect();
  phone.delete("treatments/t");
  phone.delete("intakes/t");
  await sync();
  expect(await allTreatments()).toEqual([]);
  const copy = keep.state.copies.find((c) => c.reason === "sync");
  await keep.restoreCopy(copy?.id ?? "");
  expect(ids(await allTreatments())).toEqual(["t"]);
  expect(ids((await stored()).intakes)).toEqual(["t:2026-01-01:08:00"]);
  await sync();
  expect(phone.has("treatments/t")).toBe(true);
});

test("nothing but these records is read, and forgetting leaves the storage alone", async () => {
  await fill();
  await setKv("scope", "fr");
  await connect();
  expect([...phone.keys()].some((key) => !/^(profiles|items|treatments|intakes)\//.test(key))).toBe(
    false,
  );
  const before = [...files.values()].map((f) => f.sha);
  await keep.forget();
  await wipeAll();
  expect(await getKv("sharedProfiles")).toBeUndefined();
  expect([...files.values()].map((f) => f.sha)).toEqual(before);
});
