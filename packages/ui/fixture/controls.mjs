// Run against the Vite build. All requests are served from the fixture directory.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve, sep } from "node:path";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const root = fileURLToPath(new URL("./dist", import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  for (const width of [390, 1280]) for (const theme of ["dark", "light"]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 600 });
    page.setDefaultTimeout(8_000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => {
      const file = resolve(root, "." + new URL(route.request().url()).pathname);
      return file.startsWith(root + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    await page.goto("https://controls.test/index.html?theme=" + theme);
    await page.waitForSelector(".adw-switch");
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), theme);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert(await page.evaluate(() => document.fonts.check('15px "Adwaita Sans"')));
    const toggle = page.getByRole("switch", { name: "Notifications" });
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await toggle.press("Space");
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    const box = page.getByRole("checkbox", { name: "Off", exact: true });
    await box.press("Space");
    assert(await box.isChecked());
    await page.getByRole("radio", { name: "Daily", exact: true }).press("ArrowRight");
    assert(await page.getByRole("radio", { name: "Weekly", exact: true }).isChecked());
    const range = page.getByRole("slider", { name: "Volume" });
    await range.press("ArrowRight");
    assert.equal(await range.inputValue(), "31");
    const input = page.getByRole("textbox", { name: /Contact email/ });
    await input.fill("a@example.test");
    assert(await input.evaluate(el => el.labels.length === 1 && el.labels[0].getBoundingClientRect().bottom <= el.getBoundingClientRect().top));
    const days = page.locator('[data-ui="calendar"] [tabindex="0"]');
    const before = await days.getAttribute("aria-label");
    await days.press("ArrowRight");
    assert.notEqual(await days.getAttribute("aria-label"), before);
    await days.press("Enter");
    assert.equal(await days.getAttribute("aria-pressed"), "true");
    const trigger = page.getByRole("button", { name: "Open modal", exact: true });
    await trigger.click();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    const confirmation = page.getByRole("alertdialog", { name: "Delete this group?" });
    await page.getByRole("button", { name: "Ask before deleting" }).click();
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await confirmation.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Ask before deleting" }).press("Enter");
    await confirmation.getByRole("button", { name: "OK" }).click();
    await page.getByText("Deleted", { exact: true }).waitFor();
    await confirmation.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Dropdown" }).press("Enter");
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await page.getByRole("menuitem", { name: "Duplicate" }).waitFor({ state: "hidden" });

    const groups = page.getByRole("combobox", { name: "Groups to include" });
    await groups.fill("Board");
    await page.getByRole("option", { name: "Board games" }).click();
    await page.locator('[data-ui="select-tag"]').getByText("Board games", { exact: true }).waitFor();
    const tags = page.getByRole("combobox", { name: "Tags" });
    await tags.fill("planning,");
    await page.locator('[data-ui="select-tag"]').getByText("planning", { exact: true }).waitFor();
    await tags.press("Escape");

    await input.fill("wrong");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    assert.equal(await input.getAttribute("aria-invalid"), "true");
    await input.fill("a@example.test");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Saved", { exact: true }).waitFor();

    const pacing = page.getByRole("button", { name: "Pacing" });
    assert.equal(await pacing.getAttribute("aria-expanded"), "true");
    await pacing.press("Space");
    assert.equal(await pacing.getAttribute("aria-expanded"), "false");
    const overview = page.getByRole("tab", { name: "Overview" });
    const members = page.getByRole("tab", { name: "Members" });
    await overview.press("ArrowRight");
    await page.keyboard.press("Enter");
    assert.equal(await members.getAttribute("aria-selected"), "true");
    assert.deepEqual(errors, []);
    await page.close();
    console.log("Controls passed", width, theme);
  }
} finally {
  await browser.close();
}
