import { expect, type Page, test } from "@playwright/test";
import { fakeModel, inFrench, offlineData, startToday } from "./helpers";

test.use({
  ...inFrench,
  timezoneId: "Europe/Paris",
  viewport: { width: 360, height: 740 },
  serviceWorkers: "block",
});

test.beforeEach(async ({ page }) => {
  await offlineData(page);
});

/** Plans a treatment of the medicine at the given times, from today. */
async function plan(page: Page, med: string, times: string[]) {
  await page.goto(`./#/treatment/new?cc=fr&med=${med}`);
  for (let i = 1; i < times.length; i++)
    await page.getByRole("button", { name: "Ajouter une heure" }).click();
  for (const [i, time] of times.entries()) await page.getByLabel("Heure").nth(i).fill(time);
  await startToday(page);
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page).toHaveURL(/#\/treatments$/);
}

test("the app left open over midnight shows the new day, and reminds of every dose", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const shown: string[] = [];
    class Fake {
      static permission = "granted";
      static requestPermission = async () => "granted";
      constructor(title: string, o: { body: string }) {
        shown.push(`${title} | ${o.body}`);
      }
    }
    Object.assign(window, { Notification: Fake, shown });
  });
  await page.clock.install({ time: new Date("2026-12-23T23:55:00+01:00") });
  await plan(page, "60234100", ["23:57", "00:01"]);
  await plan(page, "63922956", ["00:01"]);
  await page.getByLabel(/Rappels quand l'app est ouverte/).click();
  await expect(page.getByLabel(/Rappels quand l'app est ouverte/)).toBeChecked();

  await page.goto("./#/today");
  await expect(page.getByText("mercredi 23 décembre 2026")).toBeVisible();
  // Every dose of the 23rd is recorded.
  const due = page.getByRole("button", { name: "Pris" });
  await expect(due).toHaveCount(3);
  for (const left of [2, 1, 0]) {
    await due.first().click();
    await expect(due).toHaveCount(left);
  }
  // Half a minute past midnight.
  await page.clock.runFor(5.5 * 60_000);
  await expect(page.getByText("jeudi 24 décembre 2026")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pris" })).toHaveCount(3);

  await page.clock.runFor(4 * 60_000);
  const shown = () => page.evaluate(() => (window as unknown as { shown: string[] }).shown);
  await expect.poll(async () => (await shown()).length).toBe(2);
  expect((await shown()).every((s) => s.includes("00:01"))).toBe(true);
  // Twenty-four hours later, still open: the next ones come too.
  await page.clock.fastForward("23:52:00");
  await page.clock.runFor(2 * 60_000);
  await expect.poll(async () => (await shown()).some((s) => s.includes("23:57"))).toBe(true);
});

test("a reminder that cannot be shown comes a minute later, and the other doses have theirs", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const shown: string[] = [];
    let refused = false;
    const registration = {
      showNotification: async (title: string) => {
        if (!refused) {
          refused = true;
          throw new TypeError("No active registration available on the ServiceWorkerRegistration.");
        }
        shown.push(title);
      },
    };
    Object.assign(window, { Notification: { permission: "granted" }, shown });
    Object.defineProperty(navigator, "serviceWorker", {
      value: { getRegistration: async () => registration, register: async () => registration },
    });
  });
  await page.clock.install({ time: new Date("2026-12-23T11:55:00+01:00") });
  await plan(page, "60234100", ["12:00"]);
  await plan(page, "63922956", ["12:00"]);
  await page.getByLabel(/Rappels quand l'app est ouverte/).click();
  await expect(page.getByLabel(/Rappels quand l'app est ouverte/)).toBeChecked();

  const shown = () => page.evaluate(() => (window as unknown as { shown: string[] }).shown);
  await page.clock.runFor(5.5 * 60_000);
  await expect.poll(async () => (await shown()).length).toBe(1);
  await page.clock.runFor(60_000);
  await expect.poll(async () => (await shown()).length).toBe(2);
  expect(new Set(await shown()).size).toBe(2);
  // Each once, however long the page stays.
  await page.clock.runFor(3 * 60_000);
  expect(await shown()).toHaveLength(2);
});

test("a treatment planned in the evening starts with the next dose, and nothing is late", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-12-23T21:00:00+01:00") });
  await page.goto("./#/treatment/new?cc=fr&med=60234100");
  const start = page.getByLabel("Du", { exact: true });
  await expect(start).toHaveValue("2026-12-24");
  await expect(page.getByText("Première prise : jeudi 24 décembre 2026 à 08:00")).toBeVisible();
  // With a dose left today, it starts today.
  await page.getByLabel("Heure").fill("22:00");
  await expect(start).toHaveValue("2026-12-23");
  await page.getByLabel("Heure").fill("08:00");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page).toHaveURL(/#\/treatments$/);
  await page.goto("./#/today");
  await expect(page.getByText("Rien de prévu ce jour-là.")).toBeVisible();

  // Started today on purpose: this morning's dose can be recorded, and is not called late.
  await plan(page, "63922956", ["08:00"]);
  await page.goto("./#/today");
  await expect(page.getByRole("button", { name: "Pris" })).toHaveCount(1);
  await expect(page.getByText("En retard")).toHaveCount(0);
});

test("two doses at the same time are refused; a dose whose hour changed keeps what was taken", async ({
  page,
}) => {
  await page.goto("./#/treatment/new?cc=fr&med=60234100");
  const unit = page.getByLabel("Unité");
  await expect(unit).toHaveValue("comprimé");
  expect(await unit.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "Ajouter une heure" }).click();
  await page.getByLabel("Heure").nth(1).fill("08:00");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText(/^Deux prises ont la même heure/)).toBeVisible();
  await page.getByRole("button", { name: "Supprimer" }).nth(1).click();
  await startToday(page);
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page).toHaveURL(/#\/treatments$/);

  await page.goto("./#/today");
  // The name has room beside the hour, whatever the buttons need.
  const name = page.getByRole("link", { name: /DOLIPRANE/ });
  expect((await name.boundingBox())?.width).toBeGreaterThan(150);
  await page.getByRole("button", { name: "Pris" }).click();
  await page.getByRole("link", { name: /DOLIPRANE/ }).click();
  await page.getByLabel("Heure").fill("09:00");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page).toHaveURL(/#\/treatments$/);
  await page.goto("./#/today");
  const rows = page.locator("main li");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("08:00");
  await expect(rows.first()).toContainText("Annuler");
});

test("a dose one person took does not count for the person the treatment is given to", async ({
  page,
}) => {
  await plan(page, "60234100", ["08:00"]);
  await page.goto("./#/today");
  await page.getByRole("button", { name: "Pris" }).click();
  await expect(page.getByRole("button", { name: "Annuler" })).toBeVisible();
  await page.goto("./#/profiles");
  await page.getByPlaceholder("Prénom").fill("Léa");
  await page.getByRole("button", { name: "Ajouter" }).click();
  const person = page.getByRole("link", { name: "Changer de profil" });
  await expect(person).toContainText("Léa");
  await page.getByRole("button", { name: "Moi" }).click();
  await expect(person).toContainText("Moi");

  await page.goto("./#/treatments");
  await page.getByRole("link", { name: /DOLIPRANE/ }).click();
  await page.getByLabel("Appartient à").selectOption({ label: "Léa" });
  await expect(page.getByText(/^Ce que Moi a déjà pris reste/)).toBeVisible();
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page).toHaveURL(/#\/treatments$/);

  await page.goto("./#/today");
  await expect(page.getByRole("button", { name: "Annuler" })).toHaveCount(1);
  await page.goto("./#/profiles");
  await page.getByRole("button", { name: "Léa" }).click();
  await expect(person).toContainText("Léa");
  await page.goto("./#/today");
  await expect(page.getByRole("button", { name: "Pris" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Annuler" })).toHaveCount(0);
});

test("two doses at one time, restored from an older backup, are settled before one is recorded", async ({
  page,
}) => {
  const dose = (amount: string) => ({ time: "08:00", amount, unit: "comprimé" });
  const backup = {
    app: "medoc-ai",
    version: 1,
    exportedAt: "2026-01-01T00:00:00Z",
    profiles: [{ id: "p", name: "Ana", color: "#0f766e", createdAt: "2026-01-01T00:00:00Z" }],
    items: [],
    treatments: [
      {
        id: "t",
        profileId: "p",
        country: "fr",
        medId: "60234100",
        name: "DOLIPRANE 1000 mg",
        doses: [dose("1"), dose("2")],
        days: [],
        start: "2026-01-01",
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
    intakes: [],
  };
  await page.goto("./#/settings");
  await page.locator('input[type="file"][accept="application/json,.json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(page.getByText("Sauvegarde restaurée.")).toBeVisible();
  await page.goto("./#/today");
  await expect(page.getByText(/^2 prises sont prévues à 08:00/)).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Pris" })).toHaveCount(0);

  await page.getByRole("link", { name: "Modifier le traitement" }).first().click();
  await page.getByLabel("Heure").nth(1).fill("20:00");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page).toHaveURL(/#\/treatments$/);
  await page.goto("./#/today");
  await page.getByRole("button", { name: "Pris" }).first().click();
  await expect(page.getByRole("button", { name: "Annuler" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Pris" })).toHaveCount(1);
});

test("a history that cannot be read is said, and no dose is shown as due", async ({ page }) => {
  await plan(page, "60234100", ["08:00"]);
  await page.goto("./#/today");
  await page.getByRole("button", { name: "Pris" }).click();
  await expect(page.getByRole("button", { name: "Annuler" })).toBeVisible();
  await page.evaluate(() => {
    const real = IDBIndex.prototype.getAll;
    const w = window as unknown as { readable: boolean };
    IDBIndex.prototype.getAll = function (this: IDBIndex, ...args: []) {
      if (!w.readable) throw new DOMException("Blocked", "UnknownError");
      return real.apply(this, args);
    };
  });
  const unread = page.getByText(/^Ce qui a déjà été pris n'a pas pu être lu/);
  await page.goto("./#/");
  await expect(unread).toBeVisible();
  await expect(page.getByText("Aucune prise prévue aujourd'hui.")).toHaveCount(0);
  await page.goto("./#/today");
  await expect(unread).toBeVisible();
  await expect(page.getByRole("button", { name: "Pris" })).toHaveCount(0);

  await page.evaluate(() => Object.assign(window, { readable: true }));
  await page.getByRole("button", { name: "Réessayer" }).click();
  await expect(page.getByRole("button", { name: "Annuler" })).toBeVisible();
  await expect(unread).toHaveCount(0);
});

test("alerts that could not be read are said, not taken for nothing to worry about", async ({
  page,
}) => {
  let broken = true;
  await page.route(/\/data\/fr\/alerts\.json/, (route) =>
    broken ? route.fulfill({ status: 503, body: "" }) : route.fallback(),
  );
  await page.goto("./#/item/new?cc=fr&med=63922956");
  await page.getByRole("button", { name: "Ajouter" }).click();
  await expect(page).toHaveURL(/#\/cabinet$/);
  const unread = page.getByText(/^Les alertes n'ont pas pu être lues \(France\)/);
  await page.goto("./#/");
  await expect(unread).toBeVisible();
  await page.goto("./#/med/fr/63922956");
  await expect(unread).toBeVisible();
  await page.goto("./#/alerts");
  await expect(unread).toBeVisible();
  await expect(page.getByText("Rien ne demande votre attention.")).toHaveCount(0);

  broken = false;
  await page.getByRole("button", { name: "Réessayer" }).click();
  await expect(page.getByText("Rupture de stock").first()).toBeVisible();
  await expect(unread).toHaveCount(0);
});

test("a code found while another country could not be read is not opened on its own", async ({
  page,
}) => {
  let broken = true;
  await page.route(/\/data\/fr\/codes\//, (route) =>
    broken ? route.fulfill({ status: 503, body: "" }) : route.fallback(),
  );
  await page.goto("./#/scan");
  // Seven digits: a German PZN, and maybe a French CIP7.
  await page.getByPlaceholder("3400935955838").fill("0240365");
  await page.getByRole("button", { name: "Chercher" }).click();
  await expect(page.getByText(/^L'index France n'a pas pu être lu/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Ziagen/ })).toBeVisible();
  await expect(page).toHaveURL(/#\/scan$/);

  broken = false;
  await page.getByRole("button", { name: "Chercher" }).click();
  await expect(page.getByRole("heading", { name: /Ziagen/ })).toBeVisible();
});

test("pausing checks the dates as saving does", async ({ page }) => {
  await plan(page, "60234100", ["08:00"]);
  await page.getByRole("link", { name: /DOLIPRANE/ }).click();
  await page.getByLabel("Du", { exact: true }).fill("");
  await page.getByRole("button", { name: "Mettre en pause" }).click();
  await expect(page.getByLabel("Du", { exact: true })).toBeFocused();
  await expect(page).toHaveURL(/#\/treatment\//);
  await page.getByLabel("Du", { exact: true }).fill("2026-01-01");
  await page.getByRole("button", { name: "Mettre en pause" }).click();
  await expect(page).toHaveURL(/#\/treatments$/);
  await expect(page.getByText("En pause", { exact: true })).toBeVisible();
});

test("a slow answer to an earlier search does not replace the results on screen", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  await page.route(/api\.fda\.gov\/drug\/ndc/, async (route) => {
    await held;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        results: [
          {
            product_ndc: "1-1",
            product_type: "HUMAN OTC DRUG",
            brand_name: "Advil",
            packaging: [],
          },
        ],
      }),
    });
  });
  await page.goto("./#/search");
  await page.getByRole("searchbox").fill("advil");
  await page.getByRole("searchbox").press("Enter");
  await page.getByRole("searchbox").fill("doliprane");
  await expect(page.getByRole("link", { name: /DOLIPRANE 1000 mg/ })).toBeVisible();
  release();
  await page.waitForTimeout(500);
  await expect(page.getByRole("link", { name: /DOLIPRANE 1000 mg/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Advil/ })).toHaveCount(0);
});

test("Enter pressed right after typing keeps what the live search found", async ({ page }) => {
  await page.route(/api\.fda\.gov\/drug\/ndc/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        results: [
          {
            product_ndc: "1-1",
            product_type: "HUMAN OTC DRUG",
            brand_name: "Advil",
            packaging: [],
          },
        ],
      }),
    }),
  );
  await page.goto("./#/search");
  await page.getByRole("searchbox").fill("advil");
  await page.getByRole("searchbox").press("Enter");
  // The search made while typing would come after the one asked for.
  await page.waitForTimeout(500);
  await expect(page.getByRole("link", { name: /Advil/ })).toBeVisible();
});

test("a box read by the AI on a photo is a choice, marked as read by the AI", async ({ page }) => {
  await fakeModel(page, {
    json: {
      name: "Doliprane",
      strength: "1000 mg",
      form: "comprimé",
      codes: ["3400935955838"],
      lot: "A1",
      expiry: "2027-04",
    },
  });
  await page.goto("./#/scan");
  const blank = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    c.getContext("2d")?.fillRect(0, 0, 64, 64);
    return c.toDataURL("image/png").split(",")[1] ?? "";
  });
  await page.locator('input[type="file"]').setInputFiles({
    name: "box.png",
    mimeType: "image/png",
    buffer: Buffer.from(blank, "base64"),
  });
  const choice = page.getByRole("link", { name: /DOLIPRANE 1000 mg/ });
  await expect(choice).toHaveCount(1);
  await expect(page).toHaveURL(/#\/scan$/);
  await choice.click();
  await expect(page.getByText("Lu sur la photo par l'IA : à vérifier sur la boîte")).toBeVisible();
  // A month alone lasts until its last day.
  await expect(page.getByText("Lot A1 · Expire le 30 avr. 2027")).toBeVisible();
});

test("restoring a backup asks first and can be undone; a damaged file changes nothing", async ({
  page,
}) => {
  await page.goto("./#/item/new?cc=fr&med=60234100");
  await page.getByLabel("Notes").fill("à garder");
  await page.getByRole("button", { name: "Ajouter" }).click();
  await expect(page).toHaveURL(/#\/cabinet$/);
  await page.goto("./#/settings");
  const file = (content: string) => ({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(content),
  });
  const input = page.locator('input[type="file"][accept="application/json,.json"]');
  await input.setInputFiles(file('{"app":"medoc-ai","version":1'));
  await expect(page.getByText(/n'est pas une sauvegarde de Medoc/)).toBeVisible();

  const empty = { app: "medoc-ai", version: 1, exportedAt: "2026-01-01T00:00:00Z" };
  await input.setInputFiles(
    file(JSON.stringify({ ...empty, profiles: [], items: [], treatments: [], intakes: [] })),
  );
  await expect(page.getByText(/va remplacer ce qui est sur cet appareil \(1 boîtes/)).toBeVisible();
  await page.getByRole("button", { name: "Remplacer" }).click();
  await expect(page.getByText("Sauvegarde restaurée.")).toBeVisible();
  await page.getByRole("button", { name: /^Annuler la restauration/ }).click();
  await expect(page.getByText(/^Restauration annulée/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Annuler la restauration/ })).toHaveCount(0);
  await page.goto("./#/cabinet");
  await expect(page.getByRole("link", { name: /DOLIPRANE/ })).toBeVisible();
});

test("restoring over people without a box asks first too, and can be undone", async ({ page }) => {
  await page.goto("./#/profiles");
  await page.getByPlaceholder("Prénom").fill("Léa");
  await page.getByRole("button", { name: "Ajouter" }).click();
  await expect(page.getByRole("link", { name: "Changer de profil" })).toContainText("Léa");
  await page.goto("./#/settings");
  const empty = { profiles: [], items: [], treatments: [], intakes: [] };
  await page.locator('input[type="file"][accept="application/json,.json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        app: "medoc-ai",
        version: 1,
        exportedAt: "2026-01-01T00:00:00Z",
        ...empty,
      }),
    ),
  });
  await expect(
    page.getByText(/sur cet appareil \(0 boîtes, 0 traitements, 2 profils\)/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Remplacer" }).click();
  await expect(page.getByText("Sauvegarde restaurée.")).toBeVisible();
  await page.getByRole("button", { name: /^Annuler la restauration/ }).click();
  await expect(page.getByText(/^Restauration annulée/)).toBeVisible();
  await page.goto("./#/profiles");
  await expect(page.getByRole("button", { name: "Léa" })).toBeVisible();
});

test("a deletion the storage refuses is not said to be done", async ({ page }) => {
  await page.goto("./#/item/new?cc=fr&med=60234100");
  await page.getByRole("button", { name: "Ajouter" }).click();
  await expect(page).toHaveURL(/#\/cabinet$/);
  await page.evaluate(() => {
    const refuse = () => {
      throw new DOMException("Blocked", "UnknownError");
    };
    IDBObjectStore.prototype.delete = refuse;
    IDBObjectStore.prototype.clear = refuse;
  });
  await page.getByRole("link", { name: /DOLIPRANE/ }).click();
  await page.getByRole("button", { name: "Supprimer" }).click();
  await page.getByRole("button", { name: "Oui", exact: true }).click();
  await expect(page.getByText(/^Non enregistré/)).toBeVisible();

  await page.goto("./#/settings");
  await page.getByRole("button", { name: "Tout supprimer" }).click();
  await page.getByRole("button", { name: "Oui, tout supprimer" }).click();
  await expect(page.getByText(/^Non enregistré/)).toBeVisible();
  await expect(page.getByText("Tout a été supprimé.")).toHaveCount(0);
});

test("a browser that blocks site data still opens the app and its leaflets", async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ["indexedDB", "localStorage", "sessionStorage"])
      Object.defineProperty(window, name, {
        get() {
          throw new DOMException("The operation is insecure.", "SecurityError");
        },
      });
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("./#/med/fr/60234100");
  await expect(page.getByRole("heading", { name: /DOLIPRANE 1000 mg/ })).toBeVisible();
  // In English: no choice can be read here.
  await page.getByRole("tab", { name: "Leaflet" }).click();
  await expect(page.locator("#sec-rcp-4\\.5")).toBeVisible();
  for (const to of ["settings", "today", "alerts"]) await page.goto(`./#/${to}`);
  await expect(page.getByRole("main")).toBeVisible();
  expect(errors).toEqual([]);
});

test("what a first visit reads is kept for the next one without a network", async ({ page }) => {
  await page.goto("./#/med/fr/60234100");
  await expect(page.getByRole("heading", { name: /DOLIPRANE 1000 mg/ })).toBeVisible();
  const kept = (file: string) =>
    page.evaluate(async (f) => Boolean(await caches.match(new URL(f, document.baseURI))), file);
  await expect.poll(() => kept("data/countries.json")).toBe(true);
  await expect.poll(() => kept("data/fr/manifest.json")).toBe(true);
});

test("a search whose index cannot be read does not say that nothing matches", async ({ page }) => {
  let down = true;
  await page.route(/\/data\/fr\/search\.json/, (route) =>
    down ? route.abort() : route.fallback(),
  );
  await page.goto("./#/search");
  await page.getByRole("searchbox").fill("doliprane");
  await expect(page.getByText(/^Recherche impossible : France/)).toBeVisible();
  await expect(page.getByText("Aucun médicament ne correspond.")).toHaveCount(0);
  down = false;
  await page.getByRole("button", { name: "Réessayer" }).click();
  await expect(page.getByRole("link", { name: /DOLIPRANE 1000 mg/ })).toBeVisible();
  await expect(page.getByText(/^Recherche impossible/)).toHaveCount(0);
});

test("a browser that keeps no file is not told a country is available offline", async ({
  page,
}) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, "caches"));
  await page.goto("./#/settings");
  await page.getByRole("button", { name: "Rendre disponible hors ligne" }).first().click();
  await expect(page.getByText(/rien n'a été rendu disponible hors ligne/)).toBeVisible();
  await expect(page.getByText("Disponible hors ligne.", { exact: true })).toHaveCount(0);
});

test("a leaflet the app does not have still leads to the official one", async ({ page }) => {
  await page.route(/\/docs\/60234100/, (route) => route.fulfill({ status: 404, body: "" }));
  await page.goto("./#/med/fr/60234100");
  await page.getByRole("tab", { name: "Notice" }).click();
  await expect(page.getByRole("link", { name: "Notice", exact: true })).toHaveAttribute(
    "href",
    /base-donnees-publique\.medicaments\.gouv\.fr\/medicament\/60234100/,
  );
});

test("the skip link goes to the content and stays on the page", async ({ page }) => {
  await page.goto("./#/settings");
  await page.getByRole("button", { name: "Aller au contenu" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main")).toBeFocused();
  await expect(page).toHaveURL(/#\/settings$/);
});

test("the day chosen while a dose is being written is shown", async ({ page }) => {
  await plan(page, "60234100", ["08:00"]);
  await page.goto("./#/today");
  await expect(page.getByRole("button", { name: "Pris" })).toBeVisible();
  // The storage is busy for a moment, as with a write of another tab.
  await page.evaluate(async () => {
    const name = (await indexedDB.databases())[0]?.name ?? "";
    const db = await new Promise<IDBDatabase>((done) => {
      const open = indexedDB.open(name);
      open.onsuccess = () => done(open.result);
    });
    const store = db.transaction("intakes", "readwrite").objectStore("intakes");
    const until = Date.now() + 1500;
    const keep = () => {
      if (Date.now() < until) store.count().onsuccess = keep;
      else db.close();
    };
    keep();
  });
  await page.getByRole("button", { name: "Pris" }).click();
  await page.getByRole("button", { name: "Jour suivant" }).click();
  // The next day has its own dose, not recorded yet.
  await page.waitForTimeout(2500);
  await expect(page.getByRole("button", { name: "Pris" })).toBeVisible();
  await page.getByRole("button", { name: "Jour précédent" }).click();
  await expect(page.getByText("Pris", { exact: true })).toBeVisible();
});

test("of two boxes in view, a frame that reads only one keeps the choice", async ({ page }) => {
  await page.addInitScript(() => {
    const L = "0001101 0011001 0010011 0111101 0100011 0110001 0101111 0111011 0110111 0001011";
    const left = L.split(" ");
    const right = left.map((c) => c.replace(/./g, (b) => (b === "0" ? "1" : "0")));
    const even = right.map((c) => [...c].reverse().join(""));
    const parity = "LLLLLL LLGLGG LLGGLG LLGGGL LGLLGG LGGLLG LGGGLL LGLGLG LGLGGL LGGLGL".split(
      " ",
    );
    const bars = (ean: string) => {
      const [first = 0, ...d] = [...ean].map(Number);
      const start = d.slice(0, 6).map((n, i) => (parity[first]?.[i] === "G" ? even : left)[n]);
      return `101${start.join("")}01010${d
        .slice(6)
        .map((n) => right[n])
        .join("")}101`;
    };
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const show = { codes: [] as string[] };
    setInterval(() => {
      const c = canvas.getContext("2d");
      if (!c) return;
      c.fillStyle = "white";
      c.fillRect(0, 0, 1280, 720);
      c.fillStyle = "black";
      for (const [row, code] of show.codes.entries())
        for (const [i, bar] of [...bars(code)].entries())
          if (bar === "1") c.fillRect(300 + i * 5, 80 + row * 330, 5, 230);
    }, 50);
    Object.assign(window, { show });
    navigator.mediaDevices.getUserMedia = async () => canvas.captureStream();
  });
  const show = (codes: string[]) =>
    page.evaluate((c) => {
      (window as unknown as { show: { codes: string[] } }).show.codes = c;
    }, codes);
  await page.goto("./#/scan");
  await show(["3400935955838", "3400955661146"]);
  await expect(page.getByRole("link", { name: /BREVIBLOC/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /DOLIPRANE/ })).toBeVisible();

  await show(["3400935955838"]);
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/#\/scan$/);
  await expect(page.getByRole("link", { name: /BREVIBLOC/ })).toBeVisible();

  // Out of view for a while, then alone: it is the one box to open.
  await show([]);
  await page.waitForTimeout(3500);
  await show(["3400935955838"]);
  await expect(page.getByRole("heading", { name: /DOLIPRANE/ })).toBeVisible();
});

test("new alerts whose notification is refused are told about at the next opening", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const registration = {
      showNotification: async (title: string) => {
        if (!localStorage.getItem("shows"))
          throw new TypeError("No active registration available.");
        localStorage.setItem("shown", `${localStorage.getItem("shown") ?? ""}${title}|`);
      },
    };
    Object.assign(window, { Notification: { permission: "granted" } });
    Object.defineProperty(navigator, "serviceWorker", {
      value: { getRegistration: async () => registration, register: async () => registration },
    });
  });
  await plan(page, "60234100", ["08:00"]);
  await page.getByLabel(/Rappels quand l'app est ouverte/).click();
  await expect(page.getByLabel(/Rappels quand l'app est ouverte/)).toBeChecked();
  // This one is out of stock.
  await plan(page, "63922956", ["08:00"]);
  await page.goto("./#/alerts");
  await expect(page.getByText("Rupture de stock").first()).toBeVisible();

  await page.evaluate(() => localStorage.setItem("shows", "1"));
  const shown = () => page.evaluate(() => localStorage.getItem("shown")?.split("|").length ?? 1);
  await page.reload();
  await expect.poll(shown).toBe(2);
  // Once.
  await page.reload();
  await expect(page.getByText("Rupture de stock").first()).toBeVisible();
  await page.waitForTimeout(500);
  expect(await shown()).toBe(2);
});
