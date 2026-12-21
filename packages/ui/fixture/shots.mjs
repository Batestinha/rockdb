// Screenshots of the built fixture: node shots.mjs <distDir> <outDir>
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join } from "node:path";
const [dist, out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const path = join(dist, new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html"));
  try { const body = await readFile(path); res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(4173);
const browser = await chromium.launch();
const errors = [];
async function shot(name, query, width, height, opts = {}) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: !!opts.touch, isMobile: !!opts.touch });
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  await page.goto(`http://localhost:4173/index.html${query}`);
  await page.waitForTimeout(400);
  if (opts.click) { await page.locator(opts.click).first().click(); await page.waitForTimeout(300); }
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: !!opts.full });
  await page.close();
}
await shot("01-desktop-full", "", 1440, 1000, { full: true });
await shot("02-phone-full", "", 390, 844, { full: true, touch: true });
await shot("03-desktop-modal", "?open=modal", 1440, 900);
await shot("04-phone-modal", "?open=modal", 390, 844, { touch: true });
await shot("05-desktop-drawer", "?open=drawer", 1440, 900);
await shot("06-phone-drawer", "?open=drawer", 390, 844, { touch: true });
await shot("07-desktop-select-open", "", 1440, 900, { click: '[data-ui="select"] >> nth=1' });
console.log(errors.length ? `ERRORS:\n${errors.join("\n")}` : "no page errors");
await browser.close(); server.close();
