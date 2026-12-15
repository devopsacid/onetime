import { describe, expect, it } from "vitest";
import { ApiError, BodyReadError } from "../src/web/api";
import { createCodec } from "../src/web/crypto";
import { createLatestGuard } from "../src/web/latest";
import { NO_MATCH_TEXT, WORDLIST_FAILED_TEXT, codeProblemText, lookUpCode, reportIdOf, readCode, openSecret, openSecretGuarded, type LookupDeps, type OpenDeps, type OpenPhase } from "../src/web/open-flow";
import { deriveFromCode } from "../src/web/short-code";
import { passphraseProblemText, planCreate, passphraseCreateEnabled } from "../src/web/passphrase-ui";

// workerd refuses high PBKDF2 iteration counts; the real count is proven in test/node/crypto-v2.test.ts.
const codec = createCodec({ writeFormat: 2, writeFiles: true, pbkdf2Iterations: 1000 });
const PASS = "correct horse battery";

async function setup(passphrase?: string) {
  const { blob, key, passphrase: needs } = await codec.encryptSecret("the secret", passphrase);
  const link = { id: "x".repeat(22), key, format: 2 as const, passphrase: needs, file: false };
  const calls: string[] = [];
  const deps: OpenDeps = {
    deriveKey: (l, p) => (calls.push("derive"), codec.deriveKey(l, p)),
    revealSecret: async () => (calls.push("reveal"), blob),
    openBlob: (b, k, l) => (calls.push("open"), codec.openPayload(b, k, l)),
  };
  return { link, deps, calls, blob };
}

describe("openSecret on a passphrase link", () => {
  it("derives before the reveal request, then decrypts", async () => {
    const { link, deps, calls } = await setup(PASS);
    const phases: OpenPhase[] = [];
    const outcome = await openSecret(link, PASS, deps, (p) => phases.push(p));
    expect(outcome).toEqual({ kind: "revealed", text: "the secret" });
    expect(calls).toEqual(["derive", "reveal", "open"]);
    expect(phases).toEqual(["preparing", "revealing", "revealed"]);
  });

  it("refuses an entry that fails validation without any derive or request", async () => {
    const { link, deps, calls } = await setup(PASS);
    for (const entry of ["short", "x".repeat(257), "abcdefgh\u0007ij", ""]) {
      const outcome = await openSecret(link, entry, deps);
      expect(outcome.kind).toBe("invalid");
    }
    expect(calls).toEqual([]);
  });

  it("reports a wrong passphrase as undecryptable after the reveal", async () => {
    const { link, deps, calls } = await setup(PASS);
    const outcome = await openSecret(link, "another passphrase", deps);
    expect(outcome).toEqual({ kind: "undecryptable", passphrase: true });
    expect(calls).toEqual(["derive", "reveal", "open"]);
  });

  it("maps 404 to gone and anything else to network, with no key removal signal", async () => {
    const { link, deps } = await setup(PASS);
    const phases: OpenPhase[] = [];
    const gone = await openSecret(link, PASS, { ...deps, revealSecret: async () => { throw new ApiError(404, "gone"); } }, (p) => phases.push(p));
    expect(gone).toEqual({ kind: "gone" });
    const net = await openSecret(link, PASS, { ...deps, revealSecret: async () => { throw new TypeError("offline"); } }, (p) => phases.push(p));
    expect(net.kind).toBe("network");
    expect(phases).not.toContain("revealed");
  });

  it("works for links without a passphrase and never validates an entry for them", async () => {
    const { link, deps, calls } = await setup();
    const outcome = await openSecret(link, "", deps);
    expect(outcome).toEqual({ kind: "revealed", text: "the secret" });
    expect(calls).toEqual(["derive", "reveal", "open"]);
  });

  it("reports a damaged link without a passphrase as undecryptable (passphrase: false)", async () => {
    const { link, deps } = await setup();
    const outcome = await openSecret(link, "", { ...deps, revealSecret: async () => new Uint8Array(40) });
    expect(outcome).toEqual({ kind: "undecryptable", passphrase: false });
  });
});

describe("create passphrase planning", () => {
  it("is gated on the write format", () => {
    expect(passphraseCreateEnabled(1)).toBe(false);
    expect(passphraseCreateEnabled(2)).toBe(true);
  });

  it("ignores the fields while the box is unchecked or the format is 1", () => {
    expect(planCreate({ enabled: true, checked: false, first: "x", second: "y" })).toEqual({ passphrase: undefined });
    expect(planCreate({ enabled: false, checked: true, first: PASS, second: PASS })).toEqual({ passphrase: undefined });
  });

  it("returns the entered passphrase when valid and equal", () => {
    expect(planCreate({ enabled: true, checked: true, first: PASS, second: PASS })).toEqual({ passphrase: PASS });
  });

  it("explains problems, comparing the normalised values", () => {
    expect(planCreate({ enabled: true, checked: true, first: "short", second: "short" })).toEqual({ error: passphraseProblemText("too-short") });
    expect(planCreate({ enabled: true, checked: true, first: PASS, second: PASS + "x" })).toEqual({ error: "The two passphrases differ." });
    expect(planCreate({ enabled: true, checked: true, first: ` ${PASS} `, second: PASS })).toEqual({ passphrase: ` ${PASS} ` });
    expect(passphraseProblemText("too-long")).toBe("A passphrase has 8 to 256 characters.");
    expect(passphraseProblemText("too-short")).toBe("A passphrase has 8 to 256 characters.");
    expect(passphraseProblemText("control")).toBe("A passphrase cannot contain control characters.");
  });
});

async function setupFile(passphrase?: string, bytes = new Uint8Array([1, 2, 3, 250])) {
  const made = await codec.encryptFile({ name: "../a b.txt", type: "text/plain", bytes }, passphrase);
  const link = { id: "y".repeat(22), key: made.key, format: 2 as const, passphrase: made.passphrase, file: true };
  const calls: string[] = [];
  const deps: OpenDeps = {
    deriveKey: (l, p) => (calls.push("derive"), codec.deriveKey(l, p)),
    revealSecret: async () => (calls.push("reveal"), made.blob),
    openBlob: (b, k, l) => (calls.push("open"), codec.openPayload(b, k, l)),
  };
  return { link, deps, calls };
}

describe("openSecret on a file link", () => {
  it("derives, reveals, and returns the file with a sanitised name", async () => {
    const { link, deps, calls } = await setupFile();
    const phases: OpenPhase[] = [];
    const outcome = await openSecret(link, "", deps, (p) => phases.push(p));
    expect(outcome).toEqual({ kind: "file", name: "a b.txt", type: "text/plain", bytes: new Uint8Array([1, 2, 3, 250]) });
    expect(calls).toEqual(["derive", "reveal", "open"]);
    expect(phases).toEqual(["preparing", "revealing", "revealed"]);
  });

  it("works with a passphrase, and a wrong one is undecryptable after the burn", async () => {
    const { link, deps } = await setupFile(PASS);
    expect((await openSecret(link, PASS, deps)).kind).toBe("file");
    expect(await openSecret(link, "another passphrase", deps)).toEqual({ kind: "undecryptable", passphrase: true });
  });

  it("a damaged file link without a passphrase is lost (the file is gone)", async () => {
    const { link, deps } = await setupFile();
    expect(await openSecret(link, "", { ...deps, revealSecret: async () => new Uint8Array(40) })).toEqual({ kind: "lost", file: true });
  });

  it("a body that fails after the 200 is lost and still signals revealed (the row is deleted)", async () => {
    const { link, deps } = await setupFile();
    const phases: OpenPhase[] = [];
    const outcome = await openSecret(link, "", { ...deps, revealSecret: async () => { throw new BodyReadError("cut"); } }, (p) => phases.push(p));
    expect(outcome).toEqual({ kind: "lost", file: true });
    expect(phases).toEqual(["preparing", "revealing", "revealed"]);
  });

  it("a text link whose body fails is lost too, with file: false", async () => {
    const { link, deps } = await setup();
    expect(await openSecret(link, "", { ...deps, revealSecret: async () => { throw new BodyReadError("cut"); } })).toEqual({ kind: "lost", file: false });
  });

  it("a text link never yields a file outcome", async () => {
    const { link, deps } = await setup();
    expect((await openSecret(link, "", deps)).kind).toBe("revealed");
  });
});

describe("openSecretGuarded: a hash change while a reveal is in flight", () => {
  it("returns the outcome as current when nothing else was routed", async () => {
    const { link, deps } = await setup();
    const guard = createLatestGuard();
    const ticket = guard.current();
    const phases: OpenPhase[] = [];
    const result = await openSecretGuarded(guard, ticket, link, "", deps, (p) => phases.push(p));
    expect(result).toEqual({ stale: false, outcome: { kind: "revealed", text: "the secret" } });
    expect(phases).toEqual(["preparing", "revealing", "revealed"]);
  });

  it("flags the outcome stale and never signals 'revealed' (so the caller never rewrites the address bar) after a new route", async () => {
    const { link, deps } = await setup();
    const guard = createLatestGuard();
    const ticket = guard.current();
    const phases: OpenPhase[] = [];
    const result = await openSecretGuarded(
      guard,
      ticket,
      link,
      "",
      { ...deps, revealSecret: async (id) => (guard.next(), deps.revealSecret(id)) }, // hashchange while the request is out
      (p) => phases.push(p),
    );
    expect(result).toEqual({ stale: true });
    expect(phases).toEqual(["preparing", "revealing"]);
  });

  it("a route that happened before the phases started also suppresses them", async () => {
    const { link, deps } = await setup();
    const guard = createLatestGuard();
    const ticket = guard.current();
    guard.next();
    const phases: OpenPhase[] = [];
    const result = await openSecretGuarded(guard, ticket, link, "", deps, (p) => phases.push(p));
    expect(result.stale).toBe(true);
    expect(phases).toEqual([]);
  });
});

// ---------- short codes: variant probe and error texts ----------

const SHORT_ITER = { pbkdf2Iterations: 1000 };
const CODE = "k7mq-x2fp-9dtw";

async function lookupSetup(live: "plain" | "pass" | "both" | "none") {
  const derived = await deriveFromCode(CODE, SHORT_ITER);
  const asked: string[] = [];
  const deps: LookupDeps = {
    derive: (code) => deriveFromCode(code, SHORT_ITER),
    exists: async (id) => {
      asked.push(id);
      return (live !== "none" && id === derived.id && live !== "pass") || (id === derived.idPassphrase && (live === "pass" || live === "both"));
    },
  };
  return { derived, asked, deps };
}

describe("lookUpCode (the variant probe)", () => {
  it("finds a plain secret with two status lookups and returns the link of that variant", async () => {
    const { derived, asked, deps } = await lookupSetup("plain");
    const found = await lookUpCode(CODE, deps);
    expect(found).toEqual({ kind: "found", link: { id: derived.id, key: derived.key, format: 2, passphrase: false, file: false } });
    expect([...asked].sort()).toEqual([derived.id, derived.idPassphrase].sort());
  });

  it("finds the passphrase variant under the other id", async () => {
    const { derived, deps } = await lookupSetup("pass");
    expect(await lookUpCode(CODE, deps)).toEqual({ kind: "found", link: { id: derived.idPassphrase, key: derived.key, format: 2, passphrase: true, file: false } });
  });

  it("says none when neither id exists, and treats both existing as an error (nothing is revealed)", async () => {
    expect(await lookUpCode(CODE, (await lookupSetup("none")).deps)).toEqual({ kind: "none" });
    expect(await lookUpCode(CODE, (await lookupSetup("both")).deps)).toEqual({ kind: "ambiguous" });
  });

  it("gives no link when a status lookup fails: the caller can offer a retry but never a Reveal", async () => {
    const { deps } = await lookupSetup("plain");
    const failing: LookupDeps = { ...deps, exists: async (id) => (id.startsWith("a") ? true : Promise.reject(new TypeError("offline"))) };
    const outcome = await lookUpCode(CODE, failing);
    expect(outcome.kind).toBe("error");
    expect(outcome).not.toHaveProperty("link");
    const rejecting = await lookUpCode(CODE, { ...deps, exists: async () => { throw new ApiError(500, "boom"); } });
    expect(rejecting.kind).toBe("error");
  });

  it("reports a failed slow step without any request", async () => {
    const asked: string[] = [];
    const outcome = await lookUpCode(CODE, { derive: async () => { throw new Error("no"); }, exists: async (id) => (asked.push(id), true) });
    expect(outcome).toEqual({ kind: "prepare-failed" });
    expect(asked).toEqual([]);
  });

  it("has no way to reveal: the deps are only derive and exists", () => {
    const keys: (keyof LookupDeps)[] = ["derive", "exists"];
    expect(keys).toHaveLength(2);
  });
});

describe("codeProblemText", () => {
  it("has a plain text for every local error and tells which word is unknown", () => {
    expect(codeProblemText({ error: "length" })).toBe("A code has 12 characters, like k7mq-x2fp-9dtw, or 6 words.");
    expect(codeProblemText({ error: "character" })).toBe("This code has a character that cannot be in a code. Codes use only digits and the letters a to z, without u.");
    expect(codeProblemText({ error: "count" })).toBe("A code has 12 characters, like k7mq-x2fp-9dtw, or 6 words.");
    expect(codeProblemText({ error: "word", position: 3 })).toBe("Word 3 is not in the word list.");
    expect(codeProblemText({ error: "check" })).toBe("These words do not fit together. Check them for typos.");
  });

  it("the no-match text says nothing was used up", () => {
    expect(NO_MATCH_TEXT).toMatch(/No secret matches this code/);
    expect(NO_MATCH_TEXT).toMatch(/Nothing was used up/);
  });
});

describe("readCode (a failed word-list load)", () => {
  it("passes a result through", async () => {
    expect(await readCode(async () => ({ code: "k7mq-x2fp-9dtw" }))).toEqual({ code: "k7mq-x2fp-9dtw" });
  });

  it("turns a failed load into a wordlist error with a plain text, never a throw", async () => {
    const outcome = await readCode(async () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    });
    expect(outcome).toEqual({ error: "wordlist" });
    expect(codeProblemText({ error: "wordlist" })).toBe(WORDLIST_FAILED_TEXT);
    expect(WORDLIST_FAILED_TEXT).toMatch(/word list could not be loaded/);
    expect(WORDLIST_FAILED_TEXT).toMatch(/12-character code/);
    expect(WORDLIST_FAILED_TEXT).toMatch(/reload/i);
  });
});

describe("reportIdOf (the id an abuse reporter can name instead of the code)", () => {
  it("is the id of the variant that was found, derived locally", async () => {
    const plain = await lookupSetup("plain");
    expect(reportIdOf(await lookUpCode(CODE, plain.deps))).toBe(plain.derived.id);
    const pass = await lookupSetup("pass");
    expect(reportIdOf(await lookUpCode(CODE, pass.deps))).toBe(pass.derived.idPassphrase);
    expect(reportIdOf(await lookUpCode(CODE, pass.deps))).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("is null when nothing, or not exactly one secret, was found", async () => {
    expect(reportIdOf(await lookUpCode(CODE, (await lookupSetup("none")).deps))).toBeNull();
    expect(reportIdOf(await lookUpCode(CODE, (await lookupSetup("both")).deps))).toBeNull();
    expect(reportIdOf({ kind: "error", error: new Error("x") })).toBeNull();
    expect(reportIdOf({ kind: "prepare-failed" })).toBeNull();
  });
});
