// Browser e2e: header geometry. The header holds the brand, the site nav (How it works and, on the Pages sites only,
// Consulting) and the theme toggle. On phones the toggle stays on the brand row and only the nav links wrap below it:
// never sideways scroll, never overlapping targets, every target at least 44 px, at most two rows.
// The Pages builds (dist/, dist-info/) are served here by a small static server, because run.mjs serves only the
// self-host build, which has no Consulting link. They are built first unless E2E_NO_BUILD=1 and both exist.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { ORIGIN, launchBrowsers } from "./helpers.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };

if (process.env.E2E_NO_BUILD !== "1" || !existsSync(join(root, "dist-info", "consulting.html")) || !existsSync(join(root, "dist", "index.html"))) {
  const build = spawnSync("pnpm", ["build"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
  assert.equal(build.status, 0, "pnpm build failed");
}

/** Serves a build directory with Pages-style extensionless URLs; enough for layout, no API. */
function serve(dir) {
  const server = createServer((req, res) => {
    let path = normalize(decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname));
    if (path.endsWith("/")) path += "index.html";
    let file = join(dir, path);
    if (!file.startsWith(dir)) file = "";
    if (file && !existsSync(file) && existsSync(`${file}.html`)) file = `${file}.html`;
    if (!file || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })));
}

const WIDTHS = [280, 320, 375, 414, 480, 768, 1280];

/** Reads the header boxes in the page. */
function measure() {
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const header = document.querySelector(".site-header");
  const brand = header.querySelector(".brand");
  const toggle = header.querySelector("#theme-toggle");
  const links = [...header.querySelectorAll(".site-nav a")];
  return {
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    header: box(header),
    brand: box(brand),
    toggle: box(toggle),
    links: links.map((a) => ({ text: a.textContent.trim(), ...box(a) })),
  };
}

const overlap = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

describe("header geometry", () => {
  let browsers = [];
  const servers = [];
  const pages = [];

  before(async () => {
    browsers = await launchBrowsers();
    const app = await serve(join(root, "dist"));
    const info = await serve(join(root, "dist-info"));
    servers.push(app.server, info.server);
    pages.push(
      { name: "app /", url: `${app.origin}/`, links: ["How it works", "Consulting"] },
      { name: "app /command-line", url: `${app.origin}/command-line`, links: ["How it works", "Consulting"] },
      { name: "info /consulting", url: `${info.origin}/consulting`, links: ["How it works", "Consulting"] },
      { name: "info /how-it-works", url: `${info.origin}/how-it-works`, links: ["How it works", "Consulting"] },
      { name: "info /404", url: `${info.origin}/404`, links: ["How it works", "Consulting"] },
      { name: "self-host /", url: `${ORIGIN}/`, links: ["How it works"] },
    );
  });

  after(async () => {
    for (const { browser } of browsers) await browser.close();
    for (const server of servers) server.close();
  });

  it("fits every width without sideways scroll, overlap or small targets; the toggle stays on the brand row", async () => {
    for (const { name: browserName, browser } of browsers) {
      for (const scheme of ["light", "dark"]) {
        const context = await browser.newContext({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        for (const target of pages) {
          await page.goto(target.url);
          for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: 800 });
            const m = await page.evaluate(measure);
            const where = `${browserName} ${scheme} ${target.name} at ${width} px`;
            assert.deepEqual(m.links.map((l) => l.text), target.links, `${where}: nav links`);
            assert.ok(m.scrollWidth <= m.innerWidth, `${where}: scrollWidth ${m.scrollWidth} > ${m.innerWidth}`);
            const targets = [{ text: "brand", ...m.brand }, { text: "toggle", ...m.toggle }, ...m.links];
            for (const t of targets) {
              assert.ok(t.height >= 44 - 0.5 && t.width >= 44 - 0.5, `${where}: ${t.text} is ${t.width}x${t.height}`);
              assert.ok(t.left >= m.header.left - 0.5 && t.right <= m.header.right + 0.5, `${where}: ${t.text} leaves the header`);
            }
            for (let i = 0; i < targets.length; i += 1) {
              for (let j = i + 1; j < targets.length; j += 1) {
                assert.ok(!overlap(targets[i], targets[j]), `${where}: ${targets[i].text} overlaps ${targets[j].text}`);
              }
            }
            // The toggle shares the brand row (top-right corner) at every width.
            assert.ok(Math.abs(m.toggle.top - m.brand.top) <= 2, `${where}: toggle top ${m.toggle.top}, brand top ${m.brand.top}`);
            assert.ok(Math.abs(m.toggle.right - m.header.right) <= 1, `${where}: toggle is not at the right edge`);
            // At most two rows: brand row, then the links. One row once everything fits.
            const rows = new Set(targets.map((t) => Math.round(t.top))).size;
            assert.ok(rows <= 2, `${where}: ${rows} rows`);
            assert.ok(m.header.height <= 2 * 44 + 32, `${where}: header ${m.header.height} px tall`);
            if (width >= 480) assert.equal(rows, 1, `${where}: should be one row`);
          }
        }
        await context.close();
      }
    }
  });
});
