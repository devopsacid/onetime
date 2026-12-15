// Short links on the page (docs/plans/short-links.md decisions 5, 9 and section 13): create with and without a passphrase,
// open by link and by the "Have a code?" field in both spellings, typos (reported locally, or nothing burned), the code never
// in the address bar, history or a request, substitution after reveal refused (412), nothing readable after Back.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { ORIGIN, deriveFromCode, launchBrowsers, session, statusOf } from "./helpers.mjs";

const PASS = "correct horse battery";
const NO_MATCH = /No secret matches this code.*Nothing was used up/s;

const browsers = await launchBrowsers({ chromium: {}, firefox: {}, webkit: {} });
after(async () => {
  for (const { browser } of browsers) await browser.close();
});

const visible = (page, id) => page.locator(`#${id}`).waitFor({ state: "visible" });
/** The gone view first shows "Looking up the code…" while the slow step runs; wait for the real title. */
const goneTitle = (page, title) => page.waitForFunction((t) => document.getElementById("gone-title")?.textContent === t && !document.getElementById("view-gone").hidden, title);
const CODE_RE = /^[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}$/;

/** Creates a short secret through the page; returns the code, the 6 words and the link, with the page left on the created view. */
async function createShort(s, text, { passphrase, expiry } = {}) {
  const page = await s.context.newPage();
  await page.goto("/");
  await visible(page, "view-create");
  await page.locator("#secret").fill(text);
  await page.locator("#short-use").check();
  if (expiry) await page.locator("#ttl").selectOption(expiry);
  if (passphrase) {
    await page.locator("#pp-use").check();
    await page.locator("#pp-first").fill(passphrase);
    await page.locator("#pp-second").fill(passphrase);
  }
  await page.locator("#create-submit").click();
  await visible(page, "view-created");
  const code = await page.locator("#short-code").inputValue();
  assert.match(code, CODE_RE);
  const link = await page.locator("#link").inputValue();
  assert.equal(link, `${ORIGIN}/#s.${code}`);
  const words = (await page.locator("#short-words").textContent()).split(" · ");
  assert.equal(words.length, 6, "six words are shown");
  return { page, code, words, link };
}

/** Opens the code through the "Have a code?" field on a fresh page. */
async function fillCode(s, value) {
  const page = await s.context.newPage();
  await page.goto("/");
  await visible(page, "view-create");
  await page.locator("#code-input").fill(value);
  await page.locator("#code-submit").click();
  return page;
}

for (const { name, browser } of browsers) {
  describe(name, () => {
    it("create view: option limits the expiry to 1 day, honesty note next to it, files hide it", async () => {
      const s = await session(browser);
      try {
        const page = await s.context.newPage();
        await page.goto("/");
        await visible(page, "view-create");
        assert.equal(await page.locator("#short-use").isChecked(), false);
        assert.match(await page.locator("#short-note").textContent(), /weaker than the normal link/);
        assert.match(await page.locator("#short-note").textContent(), /at most 1 day/);
        await page.locator("#ttl").selectOption("604800");
        await page.locator("#short-use").check();
        assert.equal(await page.locator("#ttl").inputValue(), "86400", "7 days moves to 1 day");
        const enabled = await page.locator("#ttl option").evaluateAll((os) => os.filter((o) => !o.disabled && !o.hidden).map((o) => o.value));
        assert.deepEqual(enabled, ["3600", "86400"]);
        await page.locator("#short-use").uncheck();
        assert.equal(await page.locator("#ttl").inputValue(), "604800", "the earlier choice comes back");
        await s.verify();
      } finally {
        await s.close();
      }
    });

    it("text: create, open by the field with spaces and capitals, reveal, code never in URL, history or requests", async () => {
      const a = await session(browser);
      const b = await session(browser);
      try {
        const made = await createShort(a, "short secret ✓ <i>x</i>");
        a.watch(made.code, made.code.replaceAll("-", ""));
        b.watch(made.code, made.code.replaceAll("-", ""));
        assert.match(await made.page.locator("#created-host").textContent(), /^127\.0\.0\.1:\d+$/);
        assert.equal((await made.page.locator("#short-aloud li").allTextContents()).length, 3);
        assert.equal((await made.page.locator("#short-words-list li").count()), 6);

        const typed = made.code.replaceAll("-", " ").toUpperCase();
        const page = await b.context.newPage();
        await page.goto("/");
        await visible(page, "view-create");
        const before = await page.evaluate(() => history.length);
        await page.locator("#code-input").fill(typed);
        await page.locator("#code-submit").click();
        await visible(page, "view-open");
        assert.equal(page.url(), `${ORIGIN}/`, "the code is not in the address bar");
        assert.equal(await page.evaluate(() => history.length), before, "no history entry");
        assert.equal(await page.locator("#code-input").inputValue(), "");
        const id = (await deriveFromCode(made.code)).id;
        assert.equal(await statusOf(id), 200, "looking the code up does not burn it");
        await page.locator("#reveal").click();
        await visible(page, "view-revealed");
        assert.equal(await page.locator("#revealed").inputValue(), "short secret ✓ <i>x</i>");
        assert.equal(await statusOf(id), 404);
        await a.verify();
        await b.verify({ allowConsole: [/404/] });
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    });

    it("text: open by the link, then the used link says no secret matches and nothing was used up", async () => {
      const a = await session(browser);
      const b = await session(browser);
      try {
        const made = await createShort(a, "by link");
        const page = await b.context.newPage();
        await page.goto(made.link);
        await visible(page, "view-open");
        await page.locator("#reveal").click();
        await visible(page, "view-revealed");
        assert.equal(await page.locator("#revealed").inputValue(), "by link");
        assert.equal(await page.evaluate(() => location.hash), "", "the code left the address bar");
        const again = await b.context.newPage();
        await again.goto(made.link);
        await goneTitle(again, "No secret matches this code");
        assert.match(await again.locator("#gone-text").textContent(), NO_MATCH);
        await a.verify();
        await b.verify({ allowConsole: [/404/] });
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    });

    it("words: the shown words and a hand-typed variant open the secret", async () => {
      const a = await session(browser);
      const b = await session(browser);
      try {
        const made = await createShort(a, "by words");
        const page = await fillCode(b, made.words.join(" ").toUpperCase());
        await visible(page, "view-open");
        await page.locator("#reveal").click();
        await visible(page, "view-revealed");
        assert.equal(await page.locator("#revealed").inputValue(), "by words");

        const second = await createShort(a, "by words 2");
        const typed = second.words.map((w) => w.slice(0, 4)).join("-");
        const page2 = await b.context.newPage();
        await page2.goto(`/#s.${typed}`);
        await visible(page2, "view-open");
        await page2.locator("#reveal").click();
        await visible(page2, "view-revealed");
        assert.equal(await page2.locator("#revealed").inputValue(), "by words 2");
        await a.verify();
        await b.verify({ allowConsole: [/404/] });
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    });

    it("passphrase: the code finds the protected secret, asks the passphrase", async () => {
      const a = await session(browser);
      const b = await session(browser);
      try {
        const made = await createShort(a, "protected short", { passphrase: PASS });
        assert.equal(await made.page.locator("#created-pp-hint").isVisible(), true);
        a.watch(PASS, made.code);
        b.watch(PASS, made.code);
        const page = await fillCode(b, made.code);
        await visible(page, "view-open");
        assert.equal(await page.locator("#open-passphrase").isVisible(), true);
        assert.equal(await page.locator("#open-title").textContent(), "This secret is protected by a passphrase");
        await page.locator("#open-pass").fill(PASS);
        await page.locator("#reveal").click();
        await visible(page, "view-revealed");
        assert.equal(await page.locator("#revealed").inputValue(), "protected short");
        await a.verify();
        await b.verify({ allowConsole: [/404/] });
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    });

    it("typos: local errors send nothing; a wrong character burns nothing and the right code still works", async () => {
      const a = await session(browser);
      const b = await session(browser);
      try {
        const made = await createShort(a, "typo test");
        const page = await b.context.newPage();
        await page.goto("/");
        await visible(page, "view-create");
        await page.waitForLoadState("networkidle");
        const sent = () => b.requests.filter((r) => r.url.includes("/api/secrets")).length;
        const base = sent();
        const error = page.locator("#code-error");
        const tryCode = async (value) => {
          await page.locator("#code-input").fill(value);
          await page.locator("#code-submit").click();
          await error.waitFor({ state: "visible" });
          return (await error.textContent()).trim();
        };
        assert.equal(await tryCode("k7mq-x2fp"), "A code has 12 characters, like k7mq-x2fp-9dtw, or 6 words.");
        assert.match(await tryCode("k7mq-x2fp-9dtu"), /^This code has a character that cannot be in a code\./);
        assert.match(await tryCode("okay episode pen zzzzzzzz resemble total"), /^Word 4 is not in the word list\.$/);
        assert.equal(await tryCode("okay episode pen"), "A code has 12 characters, like k7mq-x2fp-9dtw, or 6 words.");
        const swapped = [...made.words.slice(0, 5), made.words[0] === made.words[5] ? made.words[1] : made.words[0]].join(" ");
        const checkText = await tryCode(swapped);
        assert.match(checkText, /do not fit together|No secret matches/);
        assert.equal(sent() - base <= 2, true, "only a lookup of a well-formed but wrong code may reach the server");

        const wrong = made.code.slice(0, -1) + (made.code.endsWith("z") ? "y" : "z");
        const text = await tryCode(wrong);
        assert.match(text, NO_MATCH);
        const id = (await deriveFromCode(made.code)).id;
        assert.equal(await statusOf(id), 200, "the real secret is still there");
        await page.locator("#code-input").fill(made.code);
        await page.locator("#code-submit").click();
        await visible(page, "view-open");
        await page.locator("#reveal").click();
        await visible(page, "view-revealed");
        assert.equal(await page.locator("#revealed").inputValue(), "typo test");
        await a.verify();
        await b.verify({ allowConsole: [/404/] });
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    });

    it("substitution after reveal is refused with 412, and the page shows no secret", async () => {
      const a = await session(browser);
      try {
        const made = await createShort(a, "original");
        const derived = await deriveFromCode(made.code);
        const reveal = await fetch(`${ORIGIN}/api/secrets/${derived.id}/reveal`, { method: "POST" });
        assert.equal(reveal.status, 200);
        const put = await fetch(`${ORIGIN}/api/secrets/${derived.id}?ttl=3600`, {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream", "If-None-Match": "*" },
          body: new Uint8Array(64),
        });
        assert.equal(put.status, 412, "a revealed id is remembered");
        const page = await a.context.newPage();
        await page.goto(made.link);
        await goneTitle(page, "No secret matches this code");
        await a.verify({ allowConsole: [/404/] });
      } finally {
        await a.close();
      }
    });

    it("Back after the reveal shows neither the secret nor the code", async () => {
      const a = await session(browser);
      const b = await session(browser);
      try {
        const made = await createShort(a, "back-secret-4711");
        const page = await b.context.newPage();
        await page.goto("/");
        await visible(page, "view-create");
        await page.locator("#code-input").fill(made.code);
        await page.locator("#code-submit").click();
        await visible(page, "view-open");
        await page.locator("#reveal").click();
        await visible(page, "view-revealed");
        await page.goto("/how-it-works");
        await page.goBack();
        await page.waitForLoadState("load");
        await page.waitForTimeout(300);
        const dump = await page.evaluate(() =>
          JSON.stringify({ text: document.body.innerText + document.body.textContent, values: [...document.querySelectorAll("input, textarea")].map((e) => e.value), hash: location.hash }),
        );
        assert.equal(dump.includes("back-secret-4711"), false);
        assert.equal(dump.includes(made.code), false);
        assert.equal(dump.includes(made.code.replaceAll("-", "")), false);
        await a.verify();
        await b.verify({ allowConsole: [/404/] });
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    });

    it("a blocked word-list chunk gives a clear message on the field and on a words link, burns nothing, restores the button", async () => {
      const a = await session(browser);
      const b = await session(browser);
      try {
        const made = await createShort(a, "chunk test");
        const id = (await deriveFromCode(made.code)).id;
        await b.context.route("**/assets/code-words-*.js", (route) => route.abort());
        const page = await b.context.newPage();
        await page.goto("/");
        await visible(page, "view-create");
        await page.locator("#code-input").fill(made.words.join(" "));
        await page.locator("#code-submit").click();
        await page.locator("#code-error").waitFor({ state: "visible" });
        assert.match(await page.locator("#code-error").textContent(), /word list could not be loaded.*12-character code/s);
        assert.equal(await page.locator("#code-submit").textContent(), "Open");
        assert.equal(await page.locator("#code-submit").isEnabled(), true);
        const link = await b.context.newPage();
        await link.goto(`/#s.${made.words.join("-")}`);
        await goneTitle(link, "The word list could not be loaded");
        assert.match(await link.locator("#gone-text").textContent(), /12-character code/);
        assert.equal(await statusOf(id), 200, "nothing was used up");
        // The character spelling needs no list and still works with the chunk blocked.
        await page.locator("#code-input").fill(made.code);
        await page.locator("#code-submit").click();
        await visible(page, "view-open");
        await a.verify();
        await b.verify({ allowConsole: [/404/, /code-words|Failed to load|ERR_FAILED|net::/i] });
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    });

    it("Share another secret clears the code field and its message", async () => {
      const a = await session(browser);
      try {
        const page = await a.context.newPage();
        await page.goto("/");
        await visible(page, "view-create");
        await page.locator("#code-input").fill("k7mq-x2fp");
        await page.locator("#code-submit").click();
        await page.locator("#code-error").waitFor({ state: "visible" });
        await page.locator("#secret").fill("another");
        await page.locator("#create-submit").click();
        await visible(page, "view-created");
        await page.locator("#create-another").click();
        await visible(page, "view-create");
        assert.equal(await page.locator("#code-input").inputValue(), "");
        assert.equal(await page.locator("#code-error").isHidden(), true);
        assert.equal((await page.locator("#code-error").textContent()).trim(), "");
        await a.verify();
      } finally {
        await a.close();
      }
    });

    it("the created page clears the code, words and link when it is left", async () => {
      const a = await session(browser);
      try {
        const made = await createShort(a, "leave");
        await made.page.goto("/how-it-works");
        await made.page.goBack();
        await made.page.waitForTimeout(300);
        const dump = await made.page.evaluate(() => JSON.stringify({ text: document.body.innerText, values: [...document.querySelectorAll("input, textarea")].map((e) => e.value) }));
        assert.equal(dump.includes(made.code), false);
        assert.equal(dump.includes(made.words[0] + " ·"), false);
        await a.verify();
      } finally {
        await a.close();
      }
    });

    it("report id: shown for a short code (plain and passphrase) without the code, cleared on reveal and on leave; absent for a normal link", async () => {
      const a = await session(browser);
      const b = await session(browser);
      try {
        const made = await createShort(a, "report me");
        const derived = await deriveFromCode(made.code);
        b.watch(made.code, made.code.replaceAll("-", ""));
        const page = await fillCode(b, made.code);
        await visible(page, "view-open");
        const report = page.locator("#report");
        assert.equal(await report.isVisible(), true);
        await report.locator("summary").click();
        assert.equal(await page.locator("#report-id").inputValue(), derived.id);
        assert.match(await page.locator("#report a").getAttribute("href"), /\/privacy#abuse$/);
        const text = await report.innerText();
        assert.equal(text.includes(made.code), false);
        assert.equal(await statusOf(derived.id), 200, "showing it uses nothing up");
        await page.locator("#reveal").click();
        await visible(page, "view-revealed");
        assert.equal(await page.locator("#report-id").inputValue(), "", "cleared after Reveal");
        assert.equal(await report.isHidden(), true);

        // passphrase variant shows idPassphrase; Back clears it
        const pp = await createShort(a, "report pass", { passphrase: PASS });
        const derivedPp = await deriveFromCode(pp.code);
        const page2 = await fillCode(b, pp.code);
        await visible(page2, "view-open");
        assert.equal(await page2.locator("#report-id").inputValue(), derivedPp.idPassphrase);
        await page2.goto("/how-it-works");
        await page2.goBack();
        await page2.waitForTimeout(300);
        assert.equal(await page2.locator("#report-id").inputValue(), "");
        assert.equal(await page2.locator("#report").isHidden(), true);

        // a code that matches nothing shows no report line
        const none = await fillCode(b, "0000-0000-0000");
        await none.locator("#code-error").waitFor({ state: "visible" });
        assert.equal(await none.locator("#report").isHidden(), true);

        // normal link: nothing
        const normal = await a.context.newPage();
        await normal.goto("/");
        await visible(normal, "view-create");
        await normal.locator("#secret").fill("normal");
        await normal.locator("#create-submit").click();
        await visible(normal, "view-created");
        const link = await normal.locator("#link").inputValue();
        const opener = await b.context.newPage();
        await opener.goto(link);
        await visible(opener, "view-open");
        assert.equal(await opener.locator("#report").isHidden(), true);
        assert.equal(await opener.locator("#report-id").inputValue(), "");

        await a.verify({ allowConsole: [/404/] });
        await b.verify({ allowConsole: [/404/] });
      } finally {
        await Promise.all([a.close(), b.close()]);
      }
    });
  });
}
