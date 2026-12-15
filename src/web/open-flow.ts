import { ApiError, BodyReadError } from "./api";
import type { AesKey, LinkKey, OpenedPayload } from "./crypto";
import { validatePassphrase, type PassphraseProblem } from "./passphrase";
import type { CodeInput, DerivedCode } from "./short-code";

export type OpenPhase = "preparing" | "revealing" | "revealed";

export interface OpenDeps {
  deriveKey(link: LinkKey, passphrase?: string): Promise<AesKey>;
  revealSecret(id: string): Promise<Uint8Array<ArrayBuffer>>;
  openBlob(blob: Uint8Array<ArrayBuffer>, aesKey: AesKey, link: LinkKey): Promise<OpenedPayload>;
}

export type OpenOutcome =
  | { kind: "revealed"; text: string }
  /** A file; name and type are already sanitised by openPayload. */
  | { kind: "file"; name: string; type: string; bytes: Uint8Array }
  /** The row was deleted but the body did not arrive complete, or a file did not decrypt: nothing can be retried. */
  | { kind: "lost"; file: boolean }
  /** The entry cannot be right, so nothing was derived and no request was sent. */
  | { kind: "invalid"; problem: PassphraseProblem }
  /** The server says it is gone (404). */
  | { kind: "gone" }
  /** The secret was handed over (and deleted) but did not decrypt. */
  | { kind: "undecryptable"; passphrase: boolean }
  /** Key preparation failed before any request: nothing is used up. */
  | { kind: "prepare-failed" }
  /** The reveal request failed for another reason: the caller keeps the entry for a retry. */
  | { kind: "network"; error: unknown };

/**
 * The slow key step runs before the reveal request, so a slow device never burns the secret while
 * still hashing, and an entry that fails validation never reaches the network.
 * `onPhase("revealed")` fires as soon as the secret is handed over (or lost after the delete): the caller drops the key from the address bar.
 */
export async function openSecret(
  link: LinkKey & { id: string },
  entry: string,
  deps: OpenDeps,
  onPhase: (phase: OpenPhase) => void = () => {},
): Promise<OpenOutcome> {
  const passphrase = link.passphrase ? entry : undefined;
  if (passphrase !== undefined) {
    const problem = validatePassphrase(passphrase);
    if (problem !== null) return { kind: "invalid", problem };
  }
  onPhase("preparing");
  let aesKey: AesKey;
  try {
    aesKey = await deps.deriveKey(link, passphrase);
  } catch {
    return { kind: "prepare-failed" };
  }
  onPhase("revealing");
  let blob: Uint8Array<ArrayBuffer>;
  try {
    blob = await deps.revealSecret(link.id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { kind: "gone" };
    if (error instanceof BodyReadError) {
      onPhase("revealed");
      return { kind: "lost", file: link.file };
    }
    return { kind: "network", error };
  }
  onPhase("revealed");
  try {
    const opened = await deps.openBlob(blob, aesKey, link);
    return opened.kind === "text" ? { kind: "revealed", text: opened.text } : opened;
  } catch {
    if (link.file && !link.passphrase) return { kind: "lost", file: true };
    return { kind: "undecryptable", passphrase: link.passphrase };
  }
}

/**
 * Like openSecret, for a page that can be re-routed (hashchange) while the request is out. `ticket` is the guard's current
 * ticket at submit time. If a newer route has started, the phases are no longer signalled (so the caller never rewrites the
 * address bar of the new route) and the outcome is reported as stale: the caller must ignore it.
 */
export async function openSecretGuarded(
  guard: { isCurrent(ticket: number): boolean },
  ticket: number,
  link: LinkKey & { id: string },
  entry: string,
  deps: OpenDeps,
  onPhase: (phase: OpenPhase) => void = () => {},
): Promise<{ stale: true } | { stale: false; outcome: OpenOutcome }> {
  const outcome = await openSecret(link, entry, deps, (phase) => {
    if (guard.isCurrent(ticket)) onPhase(phase);
  });
  return guard.isCurrent(ticket) ? { stale: false, outcome } : { stale: true };
}

// ---------- short codes ----------

export interface LookupDeps {
  /** The slow step (deriveFromCode). */
  derive(code: string): Promise<DerivedCode>;
  /** `GET /api/secrets/<id>`: true on 200, false on 404, throws on anything else. Never uses a secret up. */
  exists(id: string): Promise<boolean>;
}

export type CodeLookup =
  /** Exactly one variant exists: the link to reveal it with. */
  | { kind: "found"; link: LinkKey & { id: string } }
  /** Neither id exists: a typo, already opened, or expired. */
  | { kind: "none" }
  /** Both exist (chance 2^-60): reveal nothing. */
  | { kind: "ambiguous" }
  /** A status lookup failed: the variant is unknown, so no Reveal may be offered. */
  | { kind: "error"; error: unknown }
  /** The slow step failed: nothing was sent. */
  | { kind: "prepare-failed" };

/**
 * Finds out which variant (without or with a passphrase) a code names by asking the status route for both ids, in parallel
 * (docs/plans/short-links.md, decision 5). Nothing here can reveal: the deps have no reveal. Only an exact "one of the two
 * exists" answer returns a link.
 */
export async function lookUpCode(code: string, deps: LookupDeps): Promise<CodeLookup> {
  let derived: DerivedCode;
  try {
    derived = await deps.derive(code);
  } catch {
    return { kind: "prepare-failed" };
  }
  try {
    const [plain, protectedOne] = await Promise.all([deps.exists(derived.id), deps.exists(derived.idPassphrase)]);
    if (plain && protectedOne) return { kind: "ambiguous" };
    if (!plain && !protectedOne) return { kind: "none" };
    return { kind: "found", link: { id: plain ? derived.id : derived.idPassphrase, key: derived.key, format: 2, passphrase: protectedOne, file: false } };
  } catch (error) {
    return { kind: "error", error };
  }
}

/**
 * The id an abuse reporter can name instead of the code (the code is the key): the derived id of the variant that was found,
 * from the lookup that already happened. Null unless exactly one secret was found.
 */
export function reportIdOf(lookup: CodeLookup): string | null {
  return lookup.kind === "found" ? lookup.link.id : null;
}

export const NO_MATCH_TEXT =
  "No secret matches this code. Check it for typos. If it is right, it was already opened or has expired. Nothing was used up.";

export const WORDLIST_FAILED_TEXT = "The word list could not be loaded. Use the 12-character code, or reload the page and try again.";

/**
 * Runs a reader that may load the word list (a separate chunk, parseCodeInput or parseShortFragment). A failed load (offline,
 * chunk replaced by a deploy) becomes `{ error: "wordlist" }` instead of a rejected promise. Nothing has been sent at that point.
 */
export async function readCode<T>(read: () => Promise<T>): Promise<T | { error: "wordlist" }> {
  try {
    return await read();
  } catch {
    return { error: "wordlist" };
  }
}

/** What is wrong with a code that did not parse; shown before anything is derived or sent. */
export function codeProblemText(problem: { error: Extract<CodeInput, { error: string }>["error"] | "wordlist"; position?: number }): string {
  switch (problem.error) {
    case "wordlist":
      return WORDLIST_FAILED_TEXT;
    case "length":
    case "count":
      return "A code has 12 characters, like k7mq-x2fp-9dtw, or 6 words.";
    case "character":
      return "This code has a character that cannot be in a code. Codes use only digits and the letters a to z, without u.";
    case "word":
      return `Word ${problem.position} is not in the word list.`;
    case "check":
      return "These words do not fit together. Check them for typos.";
  }
}
