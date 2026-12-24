import "fake-indexeddb/auto";
import { afterAll, expect, test } from "bun:test";
import { setKv } from "../db/db";
import type { Treatment } from "../db/model";
import { createTranslator } from "../i18n";
import { notify, REMINDERS_KEY, remindersActive, remindOf } from "./notify";
import { dosesOn } from "./schedule";

const { Notification: before } = globalThis;
const { serviceWorker } = navigator;
afterAll(() => {
  Object.assign(globalThis, { Notification: before });
  Object.assign(navigator, { serviceWorker });
});

const treatment = (id: string): Treatment => ({
  id,
  profileId: "p",
  country: "fr",
  medId: id,
  name: id.toUpperCase(),
  doses: [{ time: "08:00", amount: "1", unit: "tablet" }],
  days: [],
  start: "2026-10-01",
  createdAt: "2026-10-01T00:00:00Z",
});

test("a reminder that cannot be shown costs no other dose its own, and is tried again", async () => {
  const shown: string[] = [];
  let ready = false;
  Object.assign(globalThis, { Notification: { permission: "granted" } });
  Object.assign(navigator, {
    serviceWorker: {
      getRegistration: async () => ({
        showNotification: async (title: string) => {
          if (title.includes("ONE") && !ready) throw new TypeError("No active registration");
          shown.push(title);
        },
      }),
    },
  });
  const doses = dosesOn([treatment("one"), treatment("two"), treatment("three")], [], "2026-10-15");
  const told = new Set<string>();
  const remind = () => remindOf(doses, [], createTranslator("en"), told);

  expect(await remind()).toBe(false);
  expect(shown.map((s) => s.match(/ONE|TWO|THREE/)?.[0]).sort()).toEqual(["THREE", "TWO"]);

  ready = true;
  expect(await remind()).toBe(true);
  expect(shown.filter((s) => s.includes("ONE"))).toHaveLength(1);
  expect(shown).toHaveLength(3);
});

test("reminders the browser no longer allows are not said to be on", async () => {
  await setKv(REMINDERS_KEY, true);
  Object.assign(globalThis, { Notification: { permission: "granted" } });
  expect(await remindersActive()).toBe(true);
  // Taken back in the settings of the browser, or by the browser for a site not used lately.
  Object.assign(globalThis, { Notification: { permission: "default" } });
  expect(await remindersActive()).toBe(false);
  Object.assign(globalThis, { Notification: { permission: "granted" } });
  await setKv(REMINDERS_KEY, false);
  expect(await remindersActive()).toBe(false);
});

test("a notification the browser does not allow is not taken for shown", async () => {
  Object.assign(globalThis, { Notification: { permission: "denied" } });
  expect(await notify("title", "body", "tag").catch(() => "refused")).toBe("refused");
});
