/**
 * What a person enters on a storage of their own (localkeep, on a GitHub repository in memory).
 * What must hold: nothing is lost, nothing is asked of the network while it is off, and nothing
 * readable leaves the device.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import {
  connectGithub,
  copySetupCode,
  dumpStorage,
  enterSetupCode,
  eraseBrowserData,
  expectConnected,
  type FakeGithub,
  fakeGithub,
  panel,
  requestsOutside,
  serveGithub,
  syncNow,
} from "./fake-github";
import { offlineData } from "./helpers";

const DEVICE = {
  // A service worker hides the requests from the fakes.
  serviceWorkers: "block",
  timezoneId: "Europe/Paris",
  locale: "en-GB",
  viewport: { width: 390, height: 844 },
} as const;
test.use(DEVICE);

/** What the version before this one stored, written by its own build. */
const BEFORE = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures/storage-before-sync.json"), "utf8"),
) as { stores: Record<string, [string, unknown][]> };
const FILE = "localkeep/medoc-ai.lk";
const NOW = new Date("2026-12-28T12:00:00+01:00");
const PERSONAL = ["profiles", "items", "treatments", "intakes"];

let github: FakeGithub;
async function prepare(context: BrowserContext) {
  await serveGithub(context, github);
  await context.clock.install({ time: NOW });
}
test.beforeEach(async ({ context, page }) => {
  github = fakeGithub();
  await prepare(context);
  await offlineData(page);
});

/** The app with what the version before had stored. */
async function openBefore(page: Page) {
  await page.goto("robots.txt");
  await page.evaluate(
    (stores) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("medoc-ai", 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          for (const name of ["kv", "localMeds", "localCodes", "aiCache"])
            db.createObjectStore(name);
          db.createObjectStore("datasets", { keyPath: "country" });
          db.createObjectStore("profiles", { keyPath: "id" });
          for (const name of ["items", "treatments"])
            db.createObjectStore(name, { keyPath: "id" }).createIndex("profileId", "profileId");
          const intakes = db.createObjectStore("intakes", { keyPath: "id" });
          intakes.createIndex("treatmentId", "treatmentId");
          intakes.createIndex("date", "date");
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const tx = request.result.transaction(Object.keys(stores), "readwrite");
          for (const [name, rows] of Object.entries(stores))
            for (const [key, value] of rows)
              if (name === "kv") tx.objectStore(name).put(value, key);
              else tx.objectStore(name).put(value);
          tx.oncomplete = () => {
            request.result.close();
            resolve();
          };
        };
      }),
    BEFORE.stores,
  );
  await page.goto("./");
}

const stored = (page: Page) =>
  page.evaluate(async (names) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("medoc-ai", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await Promise.all(
      names.map(
        (name) =>
          new Promise<[string, unknown[]]>((resolve) => {
            const request = db.transaction(name).objectStore(name).getAll();
            request.onsuccess = () => resolve([name, request.result]);
          }),
      ),
    );
    db.close();
    return Object.fromEntries(rows);
  }, PERSONAL);
const AS_BEFORE = Object.fromEntries(
  PERSONAL.map((name) => [name, BEFORE.stores[name]?.map(([, row]) => row)]),
);

const go = async (page: Page, route: string) => {
  await page.goto(`./#/${route}`);
  await expect(page.locator("main")).toBeVisible();
};
const doliprane = (page: Page) => page.getByRole("link", { name: /DOLIPRANE 1000 mg/ });

async function openPanel(page: Page) {
  await go(page, "settings");
  const open = page.getByRole("button", { name: "Set up your storage" });
  await expect(open.or(panel(page))).toBeVisible();
  if (await open.isVisible()) await open.click();
  await expect(panel(page)).toBeVisible();
}
async function sync(page: Page) {
  await openPanel(page);
  await syncNow(page);
  await expect(panel(page).getByRole("alert")).toBeEmpty();
}
async function connect(page: Page) {
  await openPanel(page);
  await connectGithub(page);
  await expectConnected(page);
}

/** Another browser that reaches the same storage, with what `page` has. */
async function secondDevice(browser: Browser, page: Page, before?: (phone: Page) => Promise<void>) {
  const { baseURL } = test.info().project.use;
  const context = await browser.newContext({ ...DEVICE, ...(baseURL ? { baseURL } : {}) });
  await prepare(context);
  const phone = await context.newPage();
  await offlineData(phone);
  await phone.goto("./");
  await before?.(phone);
  await openPanel(phone);
  await openPanel(page);
  await enterSetupCode(phone, await copySetupCode(page));
  await expectConnected(phone);
  return phone;
}

/** What another device did comes by itself, coming back to the page. */
async function comeBack(page: Page) {
  const { length } = github.calls;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  // It leaves a minute between two syncs that nobody asked for.
  await expect
    .poll(async () => {
      if (github.calls.length === length) await page.clock.runFor(10_000);
      return github.calls.length;
    })
    .toBeGreaterThan(length);
}

async function addBox(page: Page, quantity: string) {
  await go(page, "item/new?cc=fr&med=60234100");
  await page.getByLabel("Quantity left").fill(quantity);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page).toHaveURL(/#\/cabinet$/);
}

/** What the fixture holds, on screen. */
async function expectEverything(page: Page) {
  await go(page, "cabinet");
  await expect(doliprane(page)).toContainText("8 tablets");
  await go(page, "treatments");
  await expect(page.getByText("1 comprimé at 20:00")).toBeVisible();
  await go(page, "today?date=2026-12-27");
  await expect(page.getByRole("listitem").filter({ hasText: "08:00" })).toContainText("Taken");
  await expect(page.getByRole("listitem").filter({ hasText: "20:00" })).toContainText("Skipped");
  await go(page, "profiles");
  await expect(page.getByRole("button", { name: /^(L )?Lea/ })).toBeVisible();
}

test("off, nothing is asked of the network nor loaded, Settings included", async ({
  page,
  context,
  baseURL,
}) => {
  const outside = requestsOutside(context, baseURL ?? "");
  const loaded: string[] = [];
  context.on("request", (request) => loaded.push(request.url()));
  await openBefore(page);
  await addBox(page, "2 tablets");
  await go(page, "today");
  await page.getByRole("button", { name: "Taken", exact: true }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(2);
  await go(page, "settings");
  await expect(page.getByRole("button", { name: "Set up your storage" })).toBeVisible();
  expect(loaded.filter((url) => /localkeep|\/(sync|engine|seal|remote)-/.test(url))).toEqual([]);
  const databases = await page.evaluate(() => indexedDB.databases());
  expect(databases.map(({ name }) => name).filter((name) => name?.includes("localkeep"))).toEqual(
    [],
  );

  await openPanel(page);
  await expect(panel(page).getByText(/^Off\./)).toBeVisible();
  // The list of AI models, as before.
  expect(outside.filter((url) => !/^https:\/\/(models\.dev|openrouter\.ai)\//.test(url))).toEqual(
    [],
  );
});

test("what the version before stored opens, and stays as it was", async ({ page }) => {
  await openBefore(page);
  await expectEverything(page);
  await page.reload();
  await expectEverything(page);
  expect(await stored(page)).toEqual(AS_BEFORE);
  await connect(page);
  expect(await stored(page)).toEqual(AS_BEFORE);
});

test("erased with the browser's data, everything comes back with the setup code", async ({
  page,
}) => {
  await openBefore(page);
  await go(page, "settings");
  await page.getByRole("tab", { name: "Local / custom" }).click();
  await page.getByLabel("Endpoint (OpenAI-compatible)").fill("http://localhost:4318/fake/v1");
  await page.getByLabel("Model", { exact: true }).fill("test-model");
  await page.getByLabel(/^API key/).fill("sk-secret-of-mine");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await connect(page);
  const code = await copySetupCode(page);
  expect(github.files.get(FILE)?.bytes.toString("latin1")).not.toMatch(
    /DOLIPRANE|LOT42|Lea|secret|test-model/,
  );
  // What localkeep keeps here is what it sends: no key, no AI settings.
  const local = await dumpStorage(page);
  const kept = local.split("\n").filter((line) => line.startsWith("localkeep"));
  expect(kept.join()).not.toMatch(/secret|test-model|fake\/v1/);

  await page.goto("robots.txt");
  await eraseBrowserData(page);
  await page.goto("./");
  await go(page, "cabinet");
  await expect(page.getByText("Your cabinet is empty")).toBeVisible();
  await openPanel(page);
  await enterSetupCode(page, code);
  await expectConnected(page);
  await expectEverything(page);
  // The profile the app had made by itself gave way: two people, and not three.
  expect(await stored(page)).toEqual(AS_BEFORE);
  await go(page, "settings");
  await expect(page.getByLabel(/^API key/)).toHaveValue("");

  // After a reload it goes on by itself, Settings closed.
  await go(page, "today");
  await page.reload();
  const sha = github.files.get(FILE)?.sha;
  await page.getByRole("button", { name: "Taken", exact: true }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(2);
  await page.clock.runFor(70_000);
  await expect.poll(() => github.files.get(FILE)?.sha).not.toBe(sha);
});

test("two devices that changed the same box and recorded doses keep all of it", async ({
  page,
  browser,
}) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  await go(page, "cabinet");
  await doliprane(page).click();
  await page.getByLabel("Quantity left").fill("7 tablets");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/#\/cabinet$/);
  await go(phone, "cabinet");
  await doliprane(phone).click();
  await phone.getByLabel("Notes").fill("In the kitchen");
  await phone.getByRole("button", { name: "Save" }).click();
  await expect(phone).toHaveURL(/#\/cabinet$/);
  // The same dose on both, and one undone here.
  for (const device of [page, phone]) {
    await go(device, "today");
    await device
      .getByRole("button", { name: device === page ? "Taken" : "Skip", exact: true })
      .click();
    await expect(device.getByRole("button", { name: "Undo" })).toHaveCount(2);
  }
  await go(page, "today?date=2026-12-27");
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(2);
  await page.getByRole("listitem").filter({ hasText: "20:00" }).getByRole("button").click();
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(1);

  await sync(page);
  await sync(phone);
  await sync(page);
  for (const device of [page, phone]) {
    await go(device, "cabinet");
    await expect(doliprane(device)).toContainText("7 tablets");
    await doliprane(device).click();
    await expect(device.getByLabel("Notes")).toHaveValue("In the kitchen");
    await go(device, "today");
    await expect(device.getByRole("listitem").filter({ hasText: "20:00" })).toContainText("Taken");
    await go(device, "today?date=2026-12-27");
    await expect(device.getByRole("button", { name: "Undo" })).toHaveCount(1);
  }
  await phone.context().close();
});

test("a dose recorded on the phone shows on the page that is open", async ({ page, browser }) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  await go(page, "today");
  // Opened again, without its settings nor any change here.
  await page.reload();
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(1);
  await go(phone, "today");
  await phone.getByRole("button", { name: "Taken", exact: true }).click();
  await expect(phone.getByRole("button", { name: "Undo" })).toHaveCount(2);
  await sync(phone);
  await comeBack(page);
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(2);
  await phone.context().close();
});

test("two devices that had data each keep both", async ({ page, browser }) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page, (other) => addBox(other, "20 tablets"));
  await sync(page);
  for (const device of [page, phone]) {
    const { profiles, items } = (await stored(device)) as Record<string, unknown[]>;
    expect([profiles?.length, items?.length]).toEqual([3, 4]);
  }
  await phone.context().close();
});

test("what is being typed stays when the box changes, and when it is deleted elsewhere", async ({
  page,
  browser,
}) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  await go(page, "cabinet");
  await doliprane(page).click();
  const notes = page.getByLabel("Notes");
  await notes.fill("Give at noon");

  await go(phone, "cabinet");
  await doliprane(phone).click();
  await phone.getByLabel("Quantity left").fill("5 tablets");
  await phone.getByRole("button", { name: "Save" }).click();
  await expect(phone).toHaveURL(/#\/cabinet$/);
  await sync(phone);
  await comeBack(page);
  await expect(page.getByLabel("Quantity left")).toHaveValue("5 tablets");
  await expect(notes).toHaveValue("Give at noon");
  await expect(notes).toBeFocused();

  await go(phone, "cabinet");
  await doliprane(phone).click();
  await phone.getByRole("button", { name: "Delete" }).click();
  await phone.getByRole("button", { name: "Yes" }).click();
  await expect(phone).toHaveURL(/#\/cabinet$/);
  await sync(phone);
  await comeBack(page);
  await expect(page.getByText(/^This was deleted.* Save it to put it back/)).toBeVisible();
  await expect(notes).toHaveValue("Give at noon");
  await expect(notes).toBeFocused();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/#\/cabinet$/);
  await sync(page);
  await sync(phone);
  await go(phone, "cabinet");
  await doliprane(phone).click();
  await expect(phone.getByLabel("Notes")).toHaveValue("Give at noon");
  await expect(phone.getByLabel("Quantity left")).toHaveValue("5 tablets");

  // Not being written in, it goes, and the page says so.
  await go(page, "cabinet");
  await doliprane(page).click();
  await phone.getByRole("button", { name: "Delete" }).click();
  await phone.getByRole("button", { name: "Yes" }).click();
  await expect(phone).toHaveURL(/#\/cabinet$/);
  await sync(phone);
  await comeBack(page);
  await expect(notes).toHaveCount(0);
  await expect(
    page.getByText("This was deleted, in another tab or on another device."),
  ).toBeVisible();
  await phone.context().close();
});

test("a plan being written in another tab is put back with its doses", async ({
  page,
  context,
  browser,
}) => {
  await openBefore(page);
  const other = await context.newPage();
  await offlineData(other);
  await connect(page);
  const phone = await secondDevice(browser, page);
  await other.goto("./#/treatments");
  await doliprane(other).first().click();
  await other.getByLabel("Notes").fill("After lunch");
  await go(phone, "treatments");
  await doliprane(phone).first().click();
  await phone.getByRole("button", { name: "Delete" }).last().click();
  await phone.getByRole("button", { name: "Yes" }).click();
  await expect(phone).toHaveURL(/#\/treatments$/);
  await sync(phone);
  await sync(page);
  expect((await stored(page)).treatments).toEqual([]);
  await expect(other.getByText(/^This was deleted.* Save it to put it back/)).toBeVisible();
  await other.getByRole("button", { name: "Save" }).click();
  await expect(other).toHaveURL(/#\/treatments$/);
  await sync(page);
  await sync(phone);
  for (const device of [page, phone]) {
    const { treatments, intakes } = (await stored(device)) as Record<string, { notes?: string }[]>;
    expect(treatments?.map((t) => t.notes)).toEqual(["After lunch"]);
    expect(intakes).toHaveLength(3);
  }
  await phone.context().close();
});

test("a backup restored replaces the others' data too, and undoing it brings it back", async ({
  page,
  browser,
}) => {
  await openBefore(page);
  await go(page, "settings");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export a backup" }).click();
  const file = await (await download).path();
  await connect(page);
  const phone = await secondDevice(browser, page);
  await addBox(page, "new box");
  await sync(page);
  await page
    .locator('input[type="file"][accept="application/json,.json"]')
    .setInputFiles({ name: "b.json", mimeType: "application/json", buffer: readFileSync(file) });
  await expect(
    page.getByText(/share your storage follow at their next sync/).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Replace" }).click();
  await expect(page.getByText("Backup restored.")).toBeVisible();
  await sync(page);
  await sync(phone);
  expect(await stored(phone)).toEqual(AS_BEFORE);
  await page.getByRole("button", { name: /^Undo the restore/ }).click();
  await expect(page.getByText(/^Restore undone/)).toBeVisible();
  await sync(page);
  await sync(phone);
  await go(phone, "cabinet");
  await expect(phone.getByText("new box")).toBeVisible();
  await phone.context().close();
});

test("everything deleted here leaves the storage and the other device as they are", async ({
  page,
  browser,
}) => {
  await openBefore(page);
  await connect(page);
  const phone = await secondDevice(browser, page);
  const sha = github.files.get(FILE)?.sha;
  await page.getByRole("button", { name: "Delete everything" }).click();
  await page.getByRole("button", { name: "Yes, delete everything" }).click();
  await expect(page.getByText(/^Everything was deleted\. The copy on your storage/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Set up your storage" })).toBeVisible();
  expect(await dumpStorage(page)).not.toMatch(/DOLIPRANE|LOT42|Lea|me\/data/);
  await page.clock.runFor(70_000);
  await page.reload();
  await page.clock.runFor(70_000);
  await sync(phone);
  expect(github.files.get(FILE)?.sha).toBe(sha);
  expect(await stored(phone)).toEqual(AS_BEFORE);
  await phone.context().close();
});

test("in French, the panel speaks French too", async ({ page }) => {
  await page.goto("./");
  await page.getByRole("button", { name: "Passer en français" }).click();
  await go(page, "settings");
  await page.getByRole("button", { name: "Configurer votre stockage" }).click();
  await expect(panel(page).getByLabel("Dépôt privé")).toBeVisible();
});

test("one copy of the encryption serves the AI key and the sync, which opens offline too", async ({
  browser,
}) => {
  const assets = join(import.meta.dirname, "../dist/assets");
  // How a WebAssembly module starts, in base64.
  const holders = readdirSync(assets).filter(
    (n) => n.endsWith(".js") && readFileSync(join(assets, n), "utf8").includes("AGFzbQ"),
  );
  expect(holders).toHaveLength(1);
  const { baseURL } = test.info().project.use;
  const context = await browser.newContext({
    serviceWorkers: "allow",
    ...(baseURL ? { baseURL } : {}),
  });
  const page = await context.newPage();
  await offlineData(page);
  await page.goto("./");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await context.setOffline(true);
  await page.reload();
  await go(page, "settings");
  await page.getByRole("button", { name: "Set up your storage" }).click();
  await expect(panel(page).getByLabel("Private repository")).toBeVisible();
  expect(await page.evaluate((url) => import(url).then(() => true), `/assets/${holders[0]}`)).toBe(
    true,
  );
  await context.close();
});
