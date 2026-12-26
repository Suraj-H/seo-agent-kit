import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContextOptions, chromium, expect, type Page, test } from "@playwright/test";
import { withClient } from "../../scripts/config";

const demo = join(import.meta.dirname, "../fixtures/demo");
const password = `e2e-${crypto.randomUUID()}`;
const [owner, guest] = ["owner@example.test", "guest@example.test"];
const shots = process.env.E2E_SHOTS;

/** For what a person cannot do in the browser: letting time pass and looking at stored rows. */
const sql = (text: string, values: unknown[] = []) =>
  withClient(process.env.E2E_DATABASE_URL ?? "", async (c) => (await c.query(text, values)).rows as Record<string, unknown>[]);
const mails = (to: string) => {
  const directory = process.env.E2E_MAIL ?? "";
  return readdirSync(directory).filter((f) => JSON.parse(readFileSync(join(directory, f), "utf8")).to === to).length;
};

async function link(to: string, pattern: RegExp): Promise<string> {
  let found = "";
  await expect(() => {
    const directory = process.env.E2E_MAIL ?? "";
    const mails = readdirSync(directory)
      .sort()
      .map((f) => JSON.parse(readFileSync(join(directory, f), "utf8")))
      .filter((m) => m.to === to);
    found =
      mails
        .map((m) => (m.text as string).match(pattern)?.[0])
        .filter(Boolean)
        .at(-1) ?? "";
    expect(found).not.toBe("");
  }).toPass({ timeout: 5000 });
  return found;
}
async function signIn(page: Page, email: string, secret = password) {
  // The local server has no trusted proxy, so everyone shares one strict sign-in limit. Wait instead of weakening it.
  await expect(async () => {
    // Filled each time, because a click before the script has loaded reloads the page.
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(secret);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Too many attempts")).toBeHidden({ timeout: 1500 });
    await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"), { timeout: 3000 });
  }).toPass({ timeout: 25_000, intervals: [3000] });
}
async function register(page: Page, email: string, next = "") {
  await page.goto(`/sign-up${next}`);
  await page.getByLabel("Your name").fill("Test Person");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();
}
const upload = async (page: Page, periods: Buffer | string, pages: Buffer | string) => {
  await page
    .getByLabel("Periods file (JSON)")
    .setInputFiles({ name: "periods.json", mimeType: "application/json", buffer: Buffer.from(periods) });
  await page.getByLabel(/Pages file/).setInputFiles({ name: "pages.csv", mimeType: "text/csv", buffer: Buffer.from(pages) });
  await page.getByRole("button", { name: "Upload files" }).click();
};
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
};
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

let browser: Browser;
let page: Page;
let signedIn: BrowserContextOptions["storageState"];
let project = "";
let errors: string[] = [];
const watch = (p: Page) => {
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => {
    if (m.type() === "error" && !/status of (4\d\d)/.test(m.text())) errors.push(m.text());
  });
};
const fresh = async (options?: BrowserContextOptions) => {
  const p = await (await browser.newContext(options)).newPage();
  watch(p);
  return p;
};

test.describe.configure({ mode: "serial" });
// A new browser for each test, with the session of the last one. An installed Chrome can restart itself after half a
// minute to update, which would end a browser that all tests share.
test.beforeEach(async () => {
  const { channel } = test.info().project.use;
  browser = await chromium.launch(channel ? { channel } : {});
  page = await fresh({ storageState: signedIn });
});
test.afterEach(async () => {
  signedIn = await page.context().storageState();
  await browser.close();
  const seen = errors;
  errors = [];
  expect(seen).toEqual([]);
});

test("a click before the page's script has loaded never puts the password in the address", async () => {
  const plain = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  await plain.goto("/sign-in");
  await plain.getByLabel("Email address").fill(owner);
  await plain.getByLabel("Password", { exact: true }).fill(password);
  await plain.getByRole("button", { name: "Sign in" }).click();
  await plain.waitForLoadState();
  expect(plain.url()).not.toContain("password");
  await plain.context().close();
});

test("a new person verifies, signs in and creates a project", async () => {
  await page.goto("/");
  await expect(page).toHaveURL(/sign-in/);
  await register(page, owner);
  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(owner);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "We sent you a new link" })).toBeVisible();
  await expect(() => expect(mails(owner)).toBe(2)).toPass({ timeout: 5000 });
  await page.goto((await link(owner, /http\S+verify-email\S+/)).replace(/token=[^&]{10}/, "token=xxxxxxxxxx"));
  await expect(page.getByRole("alert").filter({ hasText: "expired or was already used" })).toBeVisible();
  await page.goto(await link(owner, /http\S+verify-email\S+/));
  await expect(page.getByText("Your email address is verified")).toBeVisible();
  await signIn(page, owner);
  await page.getByLabel("Name").fill("Alpha");
  await page.getByRole("button", { name: "Create organisation" }).click();
  await page.getByLabel("Project name").fill("Example");
  await page.getByLabel("Site address").fill("https://example.org/page");
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "without a page path" })).toBeVisible();
  await expect(page.getByLabel("Project name")).toHaveValue("Example");
  await page.getByLabel("Site address").fill("example.org");
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByRole("heading", { name: "Sources" })).toBeVisible();
  project = new URL(page.url()).pathname.replace("/sources", "");
});

test("an import shows two declines and two unmatched pages from saved rows", async () => {
  await page.goto(project);
  await expect(page.getByText("Add page data to start")).toBeVisible();
  await page.getByRole("link", { name: "Add a source" }).click();
  await upload(page, readFileSync(join(demo, "periods.json")), readFileSync(join(demo, "pages.csv")));
  await expect(page.getByText("In use")).toBeVisible();
  await page.getByRole("link", { name: "Weekly review" }).click();
  await expect(page.getByRole("heading", { name: "2 pages lost clicks" })).toBeVisible();
  await expect(page.getByText("30 fewer clicks")).toBeVisible();
  await expect(page.getByText("Missing overall comparison")).toHaveCount(2);
  await shot(page, "weekly-review");
  await page.getByRole("link", { name: "/guide" }).click();
  await expect(page.getByText("CTR 10.0%, source row 2")).toBeVisible();
  await expect(page.getByText("CTR -3.0 points")).toBeVisible();
  await expect(page.getByRole("cell", { name: /\+5 clicks/ })).toBeVisible();
});

test("finished pages move to their own list, and pages without a date say so", async () => {
  const send = async (rows: string) => {
    await page.goto(`${project}/sources`);
    await page
      .getByLabel(/End dates file/)
      .setInputFiles({ name: "dates.csv", mimeType: "text/csv", buffer: Buffer.from(`page,ends_on\n${rows}`) });
    await page.getByRole("button", { name: "Save end dates" }).click();
    await expect(page.getByText("They replace the earlier list")).toBeVisible();
    await page.goto(project);
  };
  await send("https://example.org/guide,2026-11-10");
  await expect(page.getByRole("heading", { name: "1 page lost clicks" })).toBeVisible();
  await expect(page.getByText("End date unknown")).toHaveCount(4);
  await expect(page.getByRole("link", { name: "/guide", exact: true })).toHaveCount(0);
  await shot(page, "weekly-current");
  await page.getByRole("link", { name: /finished pages?, 1 of them/ }).click();
  await expect(page.getByText("Ended 10 Nov 2026")).toBeVisible();
  await page.getByRole("link", { name: "/guide", exact: true }).click();
  await expect(page.getByText("fewer clicks are expected")).toBeVisible();
  await send("");
  await expect(page.getByRole("heading", { name: "2 pages lost clicks" })).toBeVisible();
});

test("a review is held, then approved, published and followed up", async () => {
  await page.goto(`${project}/content`);
  const form = page.locator("form", { has: page.getByRole("button", { name: "Save snapshot" }) });
  await form.getByLabel("Page address").fill("https://example.org/guide");
  await form.getByLabel("Saved on").fill("2026-11-29");
  await form.getByLabel("Format").selectOption("text/plain");
  await form.getByLabel("Or paste the content").fill(`${readFileSync(join(demo, "snapshot.txt"), "utf8")}\nRest on Friday.`);
  await form.getByRole("button", { name: "Save snapshot" }).click();
  await expect(page.getByText("Nothing to fix found")).toBeVisible();

  await page.goto(project);
  await page.getByRole("link", { name: "/guide" }).click();
  await page.getByLabel("Another possible explanation").fill("The mix of searches may have changed.");
  await page.getByLabel("Reason").fill("Confirm the session duration with the plan owner.");
  await page.getByRole("button", { name: "Save decision" }).click();
  await expect(page.getByRole("heading", { name: "Version 1: Hold" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Version 1: Hold" })).toBeVisible();

  await page.getByLabel("Does the saved page answer it?").selectOption("partial");
  await page.getByLabel("Snapshot used").selectOption({ index: 1 });
  await page.getByLabel("Exact passage").fill("Each session takes 30 minutes.");
  await page.getByLabel("Decision").selectOption("approve_edit");
  await page.getByLabel("Reason").fill("The owner confirmed the duration.");
  await page.locator("summary", { hasText: "Edit and how to judge it" }).click();
  await page.getByLabel("Proposed edit").fill("State how long each session takes.");
  await page.getByLabel("Main measure").selectOption("clicks");
  await page.getByLabel("Guardrail").fill("Key events do not fall.");
  await page.getByLabel("Follow up on").fill("2027-01-10");
  await page.getByRole("button", { name: "Save decision" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "not found word for word" })).toBeVisible();
  // Two lines, because a browser sends other line ends than the saved text has.
  const saved = (await page.locator("pre.copy").first().innerText()).split("\n");
  const first = saved.findIndex((l) => l.includes("The plan allows three sessions each week."));
  await page.getByLabel("Exact passage").fill(saved.slice(first, first + 2).join("\n"));
  await page.getByRole("button", { name: "Save decision" }).click();
  await expect(page.getByRole("heading", { name: "Version 2: Approve edit" })).toBeVisible();
  await page.getByLabel("Went live at").fill("2026-12-01T15:30");
  await page.getByLabel("Published version").fill("cms-41");
  await page.getByRole("button", { name: "Record publication" }).click();
  await expect(page.getByText("1 Dec 2026, 10:00 UTC")).toBeVisible();
  await page.getByLabel("What limits this conclusion?").fill("Too few days have passed.");
  await page.getByRole("button", { name: "Record result" }).click();
  await expect(page.getByRole("heading", { name: "Result: Insufficient evidence" })).toBeVisible();
  await expect(page.getByText("went live before its approval was saved")).toBeVisible();
  await shot(page, "page-review");
});

test("suggestions and a saved report keep their numbers", async () => {
  await page.goto(project);
  await page.getByRole("button", { name: "Find suggestions" }).click();
  await expect(page.getByText("People see this page but click less")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Edits waiting for a result" })).toBeVisible();
  await expect(page.getByText("Published, not enough evidence yet")).toBeVisible();
  await page.goto(`${project}/reports`);
  await page.getByLabel("Title").fill("Week 48");
  await page.getByRole("button", { name: "Create report" }).click();
  await expect(page.getByRole("heading", { name: "Week 48" })).toBeVisible();
  await expect(page.getByText("2 of 5 pages lost clicks")).toBeVisible();
  await expect(page.getByText(/2026\s+compared with/)).toBeVisible();
  await expect(page.getByText("Not decided").first()).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download CSV" }).click()]);
  expect(readFileSync(await file.path(), "utf8")).toContain("https://example.org/guide,100,1000,70,1000,20,150,25,200,30,Review decline");
  await shot(page, "report");
});

test("Google connects read-only, syncs, and disconnects", async () => {
  await page.goto(`${project}/sources`);
  await page.getByRole("button", { name: "Connect Search Console" }).click();
  await page.getByLabel("Property for this site").selectOption("sc-domain:example.org");
  await page.getByRole("button", { name: "Use this property" }).click();
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByRole("cell", { name: /Search Console sync/ })).toBeVisible();
  await shot(page, "sources");
  await page.goto(project);
  await expect(page.getByRole("img", { name: /Daily clicks/ })).toBeVisible();
  await shot(page, "weekly-review-synced");
  await page.goto(`${project}/sources`);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Disconnected", { exact: true })).toBeVisible();
});

test("an outage in one AI provider is never shown as a change", async () => {
  await page.goto(`${project}/visibility`);
  const add = async (name: string, whose: string, site: string) => {
    if (!(await page.getByLabel("Brand name").isVisible())) await page.locator("summary", { hasText: "Add a brand" }).click();
    await page.getByLabel("Brand name").fill(name);
    await page.getByLabel("Whose brand is it?").selectOption(whose);
    await page.getByLabel("Its websites").fill(site);
    await page.getByRole("button", { name: "Add brand" }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();
  };
  await add("Example Run", "own", "example.org");
  await add("Acme Run", "competitor", "acme.test");
  await page.getByLabel("Prompt", { exact: true }).fill("What is a good first 5K plan?");
  await page.getByRole("button", { name: "Add prompt" }).click();
  for (const set of ["baseline", "outage"]) {
    await page.goto(`${project}/visibility`);
    if (!(await page.getByRole("button", { name: "Start run" }).isVisible()))
      await page.locator("summary", { hasText: "Start a run" }).click();
    await page.getByLabel("Synthetic answers to use").selectOption(set);
    await expect(page.getByText("This run asks 4 questions")).toBeVisible();
    await page.getByRole("checkbox", { name: /Perplexity/ }).uncheck();
    await expect(page.getByText("This run asks 3 questions")).toBeVisible();
    await page.getByRole("checkbox", { name: /Perplexity/ }).check();
    await page.getByRole("button", { name: "Start run" }).click();
    await expect(
      page.getByRole("heading", { name: set === "baseline" ? "4 of 4 answers can be counted" : "3 of 4 answers can be counted" }),
    ).toBeVisible();
  }
  await expect(page.getByText("so a combined trend would mislead")).toHaveCount(2);
  await shot(page, "ai-run");
});

test("an invited viewer reads but cannot change, and loses access at once", async () => {
  const org = project.split("/p/")[0] ?? "";
  await page.goto(`${org}/settings`);
  await page.getByLabel("Email address").fill(guest);
  await page
    .locator("form", { has: page.getByRole("button", { name: "Send invitation" }) })
    .getByLabel("Role")
    .selectOption("viewer");
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText(`Invitation sent to ${guest}`)).toBeVisible();
  const invitation = await link(guest, /http\S+\/invite\/\S+/);
  const other = await fresh();
  await register(other, guest, `?next=${encodeURIComponent(new URL(invitation).pathname)}`);
  await other.goto(await link(guest, /http\S+verify-email\S+/));
  await signIn(other, guest);
  await other.getByRole("button", { name: "Accept invitation" }).click();
  await expect(other.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await other.goto(`${project}/sources`);
  await expect(other.getByRole("heading", { name: "Sources" })).toBeVisible();
  await expect(other.getByRole("button", { name: /Upload|Connect|Sync/ })).toHaveCount(0);
  expect((await other.request.get(`${project}/settings/export`)).status()).toBe(403);

  await page.reload();
  const row = page.getByRole("row", { name: new RegExp(guest) }).first();
  await row.getByRole("combobox").selectOption("removed");
  await row.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("row", { name: new RegExp(`^${guest} Viewer`) })).toHaveCount(0);
  expect((await other.goto(project))?.status()).toBe(404);
  await other.goBack();
  await expect(other.getByText("2 pages lost clicks")).toHaveCount(0);

  await other.goto("/");
  await other.getByLabel("Name").fill("Beta");
  await other.getByRole("button", { name: "Create organisation" }).click();
  await expect(other.getByRole("heading", { name: "Beta" })).toBeVisible();
  await page.goto(`${project}/reports`);
  const report = await page.getByRole("link", { name: "Week 48" }).getAttribute("href");
  expect((await other.request.get(`${report}/download`)).status()).toBe(404);
  await other.context().close();
});

test("an ended, forged or foreign session changes nothing", async () => {
  test.setTimeout(90_000); // Two sign-ins, each held back by the shared sign-in limit.
  const count = async () => Number((await sql("select count(*) n from app.questions"))[0]?.n);
  await page.goto(`${project}/content`);
  const before = await count();
  const cookies = await page.context().cookies();
  const session = cookies.find((c) => c.name.includes("session_token"));
  const token = decodeURIComponent(session?.value ?? "").split(".")[0];
  const ask = async () => {
    if (!(await page.getByLabel("Question", { exact: true }).isVisible()))
      await page.locator("summary", { hasText: "Add a question" }).click();
    await page.getByLabel("Question", { exact: true }).fill("Is this saved?");
    await page
      .locator("form", { has: page.getByRole("button", { name: "Add question" }) })
      .getByLabel("Page address")
      .fill("https://example.org/guide");
    await page.getByRole("button", { name: "Add question" }).click();
  };
  // The page is already open when the session ends, so only the server action itself can refuse.
  expect(await sql("select 1 from auth.session where token = $1", [token])).toHaveLength(1);
  await sql(`update auth.session set "expiresAt" = now() - interval '1 minute' where token = $1`, [token]);
  await ask();
  await expect(page.getByText("Your session has ended")).toBeVisible();
  expect(await count()).toBe(before);
  await page.goto(project);
  await expect(page).toHaveURL(/sign-in/);

  const forged = await browser.newContext();
  await forged.addCookies([{ ...(session as NonNullable<typeof session>), value: `${token}.${"A".repeat(43)}%3D` }]);
  const intruder = await forged.newPage();
  await intruder.goto(project);
  await expect(intruder).toHaveURL(/sign-in/);
  const foreign = await forged.request.post("/api/auth/sign-in/email", {
    headers: { origin: "https://evil.example" },
    data: { email: owner, password },
  });
  expect(foreign.status()).toBe(403);
  await forged.close();

  await page.goto("/sign-in");
  await signIn(page, owner);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/sign-in/);
  await page.goto(project);
  await expect(page).toHaveURL(/sign-in/);
  await page.goto("/sign-in");
  await signIn(page, owner);
});

test("pages work on a phone and with a keyboard", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  for (const path of ["", "/sources", "/content", "/visibility", "/reports", "/settings"]) {
    await page.goto(project + path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await noSideScroll(page);
  }
  await page.goto(project);
  await shot(page, "phone-weekly-review");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to the content" })).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("a password reset ends other sessions, and the old link stops working", async () => {
  test.setTimeout(90_000);
  const other = await fresh();
  await other.goto("/forgot-password");
  await other.getByLabel("Email address").fill(owner);
  await other.getByRole("button", { name: "Send reset link" }).click();
  await expect(other.getByText("a reset link is on its way")).toBeVisible();
  const reset = await link(owner, /http\S+reset-password\S+/);
  await other.goto(reset);
  await other.getByLabel("Password").fill(`new-${password}`);
  await other.getByRole("button", { name: "Save new password" }).click();
  await expect(other.getByText("Your new password is saved")).toBeVisible();
  await page.goto(project);
  await expect(page).toHaveURL(/sign-in/);
  await other.goto(reset);
  await expect(other.getByText(/not valid|expired/)).toBeVisible();
  await other.goto(`/sign-in?next=${encodeURIComponent("//evil.example")}`);
  await signIn(other, owner, `new-${password}`);
  expect(new URL(other.url()).host).toBe("localhost:3100");
  await other.goto(`${project}/settings`);
  await other.getByLabel(/to confirm/).fill("Example");
  other.once("dialog", (d) => d.accept());
  await other.getByRole("button", { name: "Delete project" }).click();
  await expect(other.getByText("No projects yet")).toBeVisible();

  // Better Auth's own address must refuse the only owner too, not just the form.
  const headers = { origin: "http://localhost:3100" };
  const direct = await other.request.post("/api/auth/delete-user", { data: {}, headers });
  expect(direct.ok()).toBe(false);
  expect(direct.status()).not.toBe(403);
  await other.reload();
  await expect(other.getByText("No projects yet")).toBeVisible();

  await other.getByRole("link", { name: "People and usage" }).click();
  await other.getByLabel(/to confirm/).fill("Alpha");
  other.once("dialog", (d) => d.accept());
  await other.getByRole("button", { name: "Delete organisation" }).click();
  await expect(other).not.toHaveURL(/settings/);
  await other.goto("/account");
  await other.getByLabel("Your email address").fill(owner);
  await other.getByLabel("Your password").fill(`new-${password}`);
  other.once("dialog", (d) => d.accept());
  await other.getByRole("button", { name: "Delete account" }).click();
  await expect(other).toHaveURL(/sign-in/);
  expect(await sql('select 1 from auth."user" where email = $1', [owner])).toEqual([]);
  expect(await sql("select 1 from app.organizations where name = 'Alpha'")).toEqual([]);
});

test("someone whose address was registered by another person gets in with a password reset", async () => {
  const person = await fresh();
  const email = "taken@example.test";
  await register(person, email);
  await person.goto("/forgot-password");
  await person.getByLabel("Email address").fill(email);
  await person.getByRole("button", { name: "Send reset link" }).click();
  await person.goto(await link(email, /http\S+reset-password\S+/));
  await person.getByLabel("Password").fill(`mine-${password}`);
  await person.getByRole("button", { name: "Save new password" }).click();
  await expect(person.getByText("Your new password is saved")).toBeVisible();
  await signIn(person, email, `mine-${password}`);
});

test("a person without an organisation can delete the account, and it is gone", async () => {
  const person = await fresh();
  const email = "leaver@example.test";
  await register(person, email);
  await person.goto(await link(email, /http\S+verify-email\S+/));
  await person.goto("/sign-in");
  await signIn(person, email);
  await person.goto("/account");
  await person.getByLabel("Your email address").fill(email);
  await person.getByLabel("Your password").fill(password);
  person.once("dialog", (d) => d.accept());
  await person.getByRole("button", { name: "Delete account" }).click();
  await expect(person).toHaveURL(/sign-in/);
  await person.goto("/account");
  await expect(person).toHaveURL(/sign-in/);
});
