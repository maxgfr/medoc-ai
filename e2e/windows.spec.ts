/** Two windows open on the same data, without any sync: what one does never undoes the other. */
import { expect, type Page, test } from "@playwright/test";
import { offlineData } from "./helpers";

test.use({
  timezoneId: "Europe/Paris",
  locale: "en-GB",
  viewport: { width: 390, height: 844 },
  serviceWorkers: "block",
});

let other: Page;
test.beforeEach(async ({ page, context }) => {
  await context.clock.install({ time: new Date("2026-12-28T12:00:00+01:00") });
  other = await context.newPage();
  for (const window of [page, other]) await offlineData(window);
  await page.goto("./#/profiles");
  await page.getByPlaceholder("Name").fill("Lea");
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("button", { name: /Lea/ })).toBeVisible();
});

const go = (page: Page, route: string) => page.goto(`./#/${route}`);
/** The window is shown again. */
const lookAt = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const doliprane = (page: Page) => page.getByRole("link", { name: /DOLIPRANE 1000 mg/ }).first();
const save = (page: Page) => page.getByRole("button", { name: "Save" }).click();

async function remove(page: Page) {
  await page.getByRole("button", { name: "Delete" }).last().click();
  await page.getByRole("button", { name: "Yes" }).click();
}
async function plan(page: Page) {
  await go(page, "treatment/new?cc=fr&med=60234100");
  await page.getByLabel("From").fill("2026-12-28");
  await save(page);
  await expect(page).toHaveURL(/#\/treatments$/);
}
const KEPT = "This was deleted, in another tab or on another device. Save it to put it back";

test("a box deleted with its person while it is written in stays on screen, until it is as it was", async ({
  page,
}) => {
  await go(page, "item/new?cc=fr&med=60234100");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await doliprane(page).click();
  const notes = page.getByLabel("Notes");
  await notes.fill("Give at noon");
  await go(other, "profiles");
  await remove(other);
  await expect(other.getByRole("button", { name: /Lea/ })).toHaveCount(0);
  await lookAt(page);
  await expect(page.getByText(KEPT)).toBeVisible();
  await expect(notes).toHaveValue("Give at noon");
  await expect(notes).toBeFocused();
  await notes.fill("");
  await expect(notes).toHaveCount(0);
  await expect(page.getByText("This was deleted, in another tab")).toBeVisible();
});

test("a box being added for a person deleted meanwhile brings them back", async ({ page }) => {
  await go(page, "item/new?cc=fr&med=60234100");
  await page.getByLabel("Notes").fill("Give at noon");
  await go(other, "profiles");
  await remove(other);
  await expect(other.getByRole("button", { name: /Lea/ })).toHaveCount(0);
  await lookAt(page);
  await expect(page.getByText("Lea was deleted")).toBeVisible();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page).toHaveURL(/#\/cabinet$/);
  await go(page, "profiles");
  await page.getByRole("button", { name: /Lea/ }).first().click();
  await go(page, "cabinet");
  await expect(doliprane(page)).toBeVisible();
});

test("a treatment put back after it was deleted elsewhere does not ask again for what was taken", async ({
  page,
}) => {
  await plan(page);
  await go(page, "today");
  await page.getByRole("button", { name: "Taken" }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await go(page, "treatments");
  await doliprane(page).click();
  await page.getByLabel("Notes").fill("With water");
  await go(other, "treatments");
  await doliprane(other).click();
  await remove(other);
  await expect(other).toHaveURL(/#\/treatments$/);
  await lookAt(page);
  await expect(page.getByText(KEPT)).toBeVisible();
  await save(page);
  await expect(page).toHaveURL(/#\/treatments$/);
  await go(page, "today");
  await expect(page.getByText("With water")).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Taken" })).toHaveCount(0);
});

test("a treatment put back asks for a dose that was undone just before it was deleted", async ({
  page,
}) => {
  await plan(page);
  await go(page, "today");
  await page.getByRole("button", { name: "Taken" }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await go(page, "treatments");
  await doliprane(page).click();
  await page.getByLabel("Notes").fill("With water");
  await go(other, "today");
  await other.getByRole("button", { name: "Undo" }).click();
  await expect(other.getByRole("button", { name: "Taken" })).toBeVisible();
  await go(other, "treatments");
  await doliprane(other).click();
  await remove(other);
  await expect(other).toHaveURL(/#\/treatments$/);
  await lookAt(page);
  await expect(page.getByText(KEPT)).toBeVisible();
  await save(page);
  await expect(page).toHaveURL(/#\/treatments$/);
  await go(page, "today");
  await expect(page.getByText("With water")).toBeVisible();
  await expect(page.getByRole("button", { name: "Taken" })).toBeVisible();
});

test("hours changed in both windows are shown before one replaces the other", async ({ page }) => {
  await plan(page);
  for (const window of [page, other]) {
    await go(window, "treatments");
    await doliprane(window).click();
  }
  await page.getByLabel("Amount").fill("2");
  await other.getByRole("button", { name: "Add a time" }).click();
  await save(other);
  await expect(other).toHaveURL(/#\/treatments$/);
  const notice = page.getByText(/The times were changed elsewhere meanwhile: 08:00 .*, 20:00 /);
  // This window does not know of it yet.
  await save(page);
  await expect(notice).toBeInViewport();
  await expect(page.getByLabel("Amount")).toHaveValue("2");
  await go(other, "treatments");
  await expect(other.getByText(/20:00/)).toBeVisible();
  // Said, it is a choice.
  await save(page);
  await expect(page).toHaveURL(/#\/treatments$/);
  await expect(page.getByText(/^2 .* at 08:00$/)).toBeVisible();
});

test("a last day before the first one set in the other window is not saved", async ({ page }) => {
  await plan(page);
  for (const window of [page, other]) {
    await go(window, "treatments");
    await doliprane(window).click();
  }
  await other.getByLabel("From").fill("2027-02-01");
  await save(other);
  await expect(other).toHaveURL(/#\/treatments$/);
  await page.getByLabel("Until").fill("2027-01-10");
  await save(page);
  await expect(page.getByText("This treatment was changed elsewhere meanwhile")).toBeVisible();
  await expect(page.getByLabel("From")).toHaveValue("2027-02-01");
  await save(page);
  await expect(page).toHaveURL(/#\/treatment\//);
});

test("a dose taken in one window is not skipped by the other", async ({ page }) => {
  await plan(page);
  for (const window of [page, other]) {
    await go(window, "today");
    await expect(window.getByRole("button", { name: "Skip", exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Taken" }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await other.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(other.locator("main").getByRole("listitem")).toContainText("Taken");
  await expect(other.getByRole("button", { name: "Undo" })).toBeVisible();
});

test("a name being changed stays on screen when the person is deleted elsewhere", async ({
  page,
}) => {
  await page.getByRole("listitem").filter({ hasText: "Lea" }).getByLabel("Edit").click();
  const name = page.getByRole("textbox", { name: "Name", exact: true }).first();
  await name.fill("Lea-Rose");
  await go(other, "profiles");
  await remove(other);
  await lookAt(page);
  await expect(page.getByText(KEPT)).toBeVisible();
  await expect(name).toHaveValue("Lea-Rose");
  await save(page);
  await expect(page.getByRole("button", { name: /Lea-Rose/ })).toBeVisible();
});
