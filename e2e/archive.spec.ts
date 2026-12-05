import { expect, test, type Page, type Request } from "@playwright/test";
import {
  cleanupUser,
  getUserIdByEmail,
  isContactArchived,
  seedBook,
  seedContact,
  setContactArchived,
} from "./db";
import { signupAndLogin, uniqueEmail, uniqueSlug } from "./helpers";

test.describe.configure({ mode: "serial" });

const ownerEmail = uniqueEmail("archive-owner");

let page: Page;
let bookId: string;
const ids: Record<string, string> = {};

const isDashboardPost = (request: Request) =>
  request.method() === "POST" && new URL(request.url()).pathname === "/dashboard";

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await browser.newPage();
  await signupAndLogin(page, ownerEmail);
  bookId = await seedBook({
    ownerId: await getUserIdByEmail(ownerEmail),
    slug: uniqueSlug("archive-book"),
    displayName: "Archive Owner",
  });
  for (const [key, fullName, email] of [
    ["teddy", "Teddy Lee", "teddy@example.test"],
    ["marguerite", "Marguerite Okafor", "marguerite@example.test"],
    ["walter", "Walter Brandt", "walter@example.test"],
    ["gus", "Gus Pellegrino", "gus@example.test"],
    ["ines", "Ines Castellanos", undefined],
    ["rosalind", "Rosalind Achterberg", "rosalind@example.test"],
  ] as const) {
    ids[key] = await seedContact({ bookId, fullName, email, city: "Austin" });
  }
  await page.request.get(`/dashboard/contacts/${ids.teddy}`);
});

test.afterAll(async () => {
  await cleanupUser(ownerEmail);
  await page.close();
});

async function openDashboard(path = "/dashboard") {
  await page.goto(path);
  const name = path.includes("view=archived") ? "Archived contacts" : "Contacts";
  await page.waitForFunction((label) => {
    const el = document.querySelector(`table[aria-label="${label}"]`);
    return el !== null && Object.keys(el).some((k) => k.startsWith("__reactFiber"));
  }, name);
}

const table = () => page.getByRole("table", { name: "Contacts" });
const archivedTable = () => page.getByRole("table", { name: "Archived contacts" });
const bodyRow = (name: string) => table().locator("tbody tr").filter({ hasText: name });
const archivedRow = (name: string) => archivedTable().locator("tbody tr").filter({ hasText: name });
const viewSwitch = () => page.getByRole("navigation", { name: "Active or archived contacts" });

async function archiveFromRowMenu(name: string) {
  await bodyRow(name).hover();
  await page.getByRole("button", { name: `More actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
}

test("archives one contact from its row menu, and Undo brings it back", async () => {
  await openDashboard();
  await archiveFromRowMenu("Walter Brandt");
  await expect(page.getByRole("status")).toHaveText("Archived Walter Brandt.Undo");
  await expect(bodyRow("Walter Brandt")).toHaveCount(0);
  await expect(viewSwitch()).toContainText("Active5");
  await expect(viewSwitch()).toContainText("Archived1");
  expect(await isContactArchived(ids.walter)).toBe(true);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(bodyRow("Walter Brandt")).toHaveCount(1);
  await expect(page.getByRole("status")).toHaveText("Restored Walter Brandt.");
  expect(await isContactArchived(ids.walter)).toBe(false);
});

test("archives a contact with no email from its row menu", async () => {
  await openDashboard();
  await archiveFromRowMenu("Ines Castellanos");
  await expect(bodyRow("Ines Castellanos")).toHaveCount(0);
  expect(await isContactArchived(ids.ines)).toBe(true);
  await setContactArchived(ids.ines, false);
});

test("bulk archive asks first, Escape keeps the selection, and confirming archives", async () => {
  await openDashboard();
  await bodyRow("Marguerite Okafor").getByRole("checkbox").check();
  await bodyRow("Gus Pellegrino").getByRole("checkbox").check();
  await page.getByRole("button", { name: "Archive (2)" }).click();
  const panel = page.getByRole("dialog", { name: "Confirm archive" });
  await expect(panel).toContainText(
    "Archive 2 contacts? They leave your address book and its counts, and get no more address requests.",
  );
  await expect(panel.getByRole("button", { name: "Archive 2 contacts" })).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Archive (2)" })).toBeFocused();
  await expect(bodyRow("Gus Pellegrino").getByRole("checkbox")).toBeChecked();

  await page.getByRole("button", { name: "Archive (2)" }).click();
  await bodyRow("Teddy Lee").getByRole("checkbox").check();
  await expect(panel.getByRole("button", { name: "Archive 3 contacts" })).toBeVisible();
  await bodyRow("Teddy Lee").getByRole("checkbox").uncheck();
  await panel.getByRole("button", { name: "Archive 2 contacts" }).click();

  await expect(page.getByRole("status")).toHaveText("Archived 2 contacts.");
  await expect(bodyRow("Marguerite Okafor")).toHaveCount(0);
  await expect(bodyRow("Gus Pellegrino")).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Contact actions" })).not.toContainText("selected");
  expect(await isContactArchived(ids.marguerite)).toBe(true);
  expect(await isContactArchived(ids.gus)).toBe(true);
});

test("archived contacts are left out of the active list and of Request addresses", async () => {
  await openDashboard();
  await expect(table().locator("tbody tr")).toHaveCount(4);
  await expect(table()).not.toContainText("Marguerite Okafor");
  await page.getByRole("checkbox", { name: "Select all contacts with an email" }).check();
  await page.getByRole("button", { name: "Request addresses (3)" }).click();
  await expect(page.getByRole("dialog", { name: "Confirm address request" })).toContainText(
    "Send 3 emails to 3 contacts",
  );
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Clear selection" }).click();
  await page.getByRole("button", { name: "Send to all shown" }).click();
  await expect(page.getByRole("dialog", { name: "Confirm address request" })).toContainText(
    "Send 3 emails to the 3 contacts shown (1 will be skipped: no email)",
  );
  await page.getByRole("button", { name: "Cancel" }).click();
});

test("a failed archive keeps the rows ticked and Try again resends them", async () => {
  await openDashboard();
  await bodyRow("Rosalind Achterberg").getByRole("checkbox").check();
  const dashboard = (url: URL) => url.pathname === "/dashboard";
  await page.route(
    dashboard,
    (route) => (isDashboardPost(route.request()) ? route.abort() : route.continue()),
  );
  await page.getByRole("button", { name: "Archive (1)" }).click();
  await page.getByRole("button", { name: "Archive 1 contact" }).click();
  await expect(
    page.getByText("Couldn't archive 1 contact. Check your connection and try again."),
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Confirm archive" })).toHaveCount(0);
  await expect(bodyRow("Rosalind Achterberg").getByRole("checkbox")).toBeChecked();
  expect(await isContactArchived(ids.rosalind)).toBe(false);

  await page.unroute(dashboard);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("status")).toHaveText("Archived 1 contact.");
  await expect(bodyRow("Rosalind Achterberg")).toHaveCount(0);
  expect(await isContactArchived(ids.rosalind)).toBe(true);
});

test("the archived view lists archived contacts and restores one or several", async () => {
  await openDashboard();
  await viewSwitch().getByRole("link", { name: /Archived/ }).click();
  await expect(page).toHaveURL(/view=archived/);
  await expect(archivedTable().locator("tbody tr")).toHaveCount(3);
  await expect(page.getByPlaceholder("Search archived…")).toBeVisible();

  await page.getByRole("button", { name: "Restore Gus Pellegrino" }).first().click();
  await expect(page.getByRole("status")).toHaveText("Restored Gus Pellegrino.");
  await expect(archivedRow("Gus Pellegrino")).toHaveCount(0);
  expect(await isContactArchived(ids.gus)).toBe(false);

  await archivedRow("Marguerite Okafor").getByRole("checkbox").check();
  await archivedRow("Rosalind Achterberg").getByRole("checkbox").check();
  await page.getByRole("button", { name: "Restore (2)" }).click();
  await expect(page.getByRole("status")).toHaveText("Restored 2 contacts.");
  await expect(page.getByText("Nothing archived.")).toBeVisible();
  expect(await isContactArchived(ids.marguerite)).toBe(false);
  expect(await isContactArchived(ids.rosalind)).toBe(false);
  await expect(viewSwitch()).toContainText("Active6");
  await expect(viewSwitch()).toContainText("Archived0");
});

test("search on the archived side finds archived contacts only", async () => {
  await setContactArchived(ids.walter, true);
  await openDashboard("/dashboard?view=archived");
  await page.getByPlaceholder("Search archived…").fill("Teddy");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("No archived contacts match")).toBeVisible();
  await page.getByPlaceholder("Search archived…").fill("Walter");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/view=archived/);
  await expect(archivedTable().locator("tbody tr")).toHaveText([/Walter Brandt/]);
});

test("the contact page archives and restores", async () => {
  await setContactArchived(ids.walter, false);
  await page.goto(`/dashboard/contacts/${ids.teddy}`);
  // Wait for hydration: a click before it does nothing.
  await expect(page.locator("form[data-changes-ready]")).toBeAttached();
  await page.getByRole("button", { name: "Archive contact" }).click();
  await expect(page.getByText(/^Archived .*This contact is off your list/)).toBeVisible();
  expect(await isContactArchived(ids.teddy)).toBe(true);
  await page.getByRole("button", { name: "Restore contact" }).click();
  await expect(page.getByRole("button", { name: "Archive contact" })).toBeVisible();
  expect(await isContactArchived(ids.teddy)).toBe(false);
});

test("archiving the only search result keeps the Undo banner, and Undo restores it", async () => {
  await setContactArchived(ids.rosalind, false);
  await openDashboard("/dashboard?q=Rosalind");
  await expect(table().locator("tbody tr")).toHaveCount(1);
  await archiveFromRowMenu("Rosalind Achterberg");
  await expect(page.getByText("No contacts match")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Archived Rosalind Achterberg.Undo");
  expect(await isContactArchived(ids.rosalind)).toBe(true);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(bodyRow("Rosalind Achterberg")).toHaveCount(1);
  await expect(page.getByRole("status")).toHaveText("Restored Rosalind Achterberg.");
  expect(await isContactArchived(ids.rosalind)).toBe(false);
});
