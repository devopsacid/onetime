import { toBase64Url } from "./base64url";

/**
 * The short-link code (docs/plans/short-links.md, decision 1): 12 symbols of a 32-symbol alphabet = 60 bits, shown as
 * `xxxx-xxxx-xxxx`. DOM-free. The key derivation from a code lives further down in this module.
 */

/** Crockford base32 without i, l, o, u. Value 0..31 = index. Part of the format: never change. */
export const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
export const CODE_LENGTH = 12;

const SYMBOLS = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

/** `k7mqx2fp9dtw` -> `k7mq-x2fp-9dtw`. Takes exactly the 12 canonical symbols (lower case). */
export function formatCode(symbols: string): string {
  if (!SYMBOLS.test(symbols)) throw new Error("Not a code");
  return `${symbols.slice(0, 4)}-${symbols.slice(4, 8)}-${symbols.slice(8)}`;
}

/** A fresh code: 12 random bytes, each `& 31` (256 is a multiple of 32, so no bias), 60 bits of entropy. */
export function generateCode(): string {
  const random = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  let symbols = "";
  for (const byte of random) symbols += CODE_ALPHABET[byte & 31];
  random.fill(0);
  return formatCode(symbols);
}

/**
 * Reads the character spelling: NFKC, lower case, drops `-`, `_`, any whitespace and `%20`, maps `o` to `0` and `i`, `l`
 * to `1`, then needs exactly 12 symbols of the alphabet (`u` is not one). A character that cannot be in a code is reported
 * before the length.
 */
export function normalizeCode(input: string): { code: string } | { error: "length" | "character" } {
  const cleaned = input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/%20/g, "")
    .replace(/[-_\s]/g, "")
    .replace(/o/g, "0")
    .replace(/[il]/g, "1");
  for (const ch of cleaned) if (!CODE_ALPHABET.includes(ch)) return { error: "character" };
  if (cleaned.length !== CODE_LENGTH) return { error: "length" };
  return { code: cleaned };
}

/** The code as an unsigned 64-bit big-endian integer (8 bytes, top 4 bits zero). Accepts the canonical form with or without hyphens. */
export function codeBytes(code: string): Uint8Array<ArrayBuffer> {
  const symbols = code.replaceAll("-", "");
  if (!SYMBOLS.test(symbols)) throw new Error("Not a code");
  let value = 0n;
  for (const ch of symbols) value = (value << 5n) | BigInt(CODE_ALPHABET.indexOf(ch));
  const out = new Uint8Array(8);
  for (let i = 7; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

/** Same count as blob v2's passphrase step (PBKDF2_ITERATIONS in crypto.ts); kept separate so this module stays free of the codec. */
export const CODE_PBKDF2_ITERATIONS = 600_000;

const NO_SALT = new ArrayBuffer(0);
const SALT = new TextEncoder().encode("onetime short v1");

/** What a code names: the server ids of its two variants and the link key for the unchanged blob v2 codec. */
export interface DerivedCode {
  /** Id of a secret without a passphrase (base64url, 22 characters = `ID_PATTERN`). */
  id: string;
  /** Id of a secret with a passphrase. */
  idPassphrase: string;
  /** The link key K_link (base64url, 43 characters = `KEY_PATTERN`) for `createCodec` / `encryptSecret`'s `linkKey`. */
  key: string;
}

/**
 * The slow step (docs/plans/short-links.md, decision 3), browser and CLI only; makes no network request.
 * `S = PBKDF2-SHA-256(code bytes, "onetime short v1", 600,000)`, then HKDF-SHA-256 (empty salt) with the info strings
 * "onetime short v1 id" / "… id passphrase" (128 bits each) and "… key" (256 bits). `pbkdf2Iterations` is a test hook
 * (workerd refuses high counts); production code never sets it.
 */
export async function deriveFromCode(code: string, opts: { pbkdf2Iterations?: number } = {}): Promise<DerivedCode> {
  const iterations = opts.pbkdf2Iterations ?? CODE_PBKDF2_ITERATIONS;
  if (!Number.isSafeInteger(iterations) || iterations < 1) throw new Error("Invalid iteration count");
  const password = codeBytes(code);
  let s: Uint8Array<ArrayBuffer> | undefined;
  try {
    const base = await crypto.subtle.importKey("raw", password, "PBKDF2", false, ["deriveBits"]);
    s = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: SALT, iterations }, base, 256));
    const hkdfKey = await crypto.subtle.importKey("raw", s, "HKDF", false, ["deriveBits"]);
    const bits = async (info: string, length: number) =>
      toBase64Url(
        new Uint8Array(
          await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: NO_SALT, info: new TextEncoder().encode(info) }, hkdfKey, length),
        ),
      );
    return {
      id: await bits("onetime short v1 id", 128),
      idPassphrase: await bits("onetime short v1 id passphrase", 128),
      key: await bits("onetime short v1 key", 256),
    };
  } finally {
    password.fill(0);
    s?.fill(0);
  }
}

export type CodeInput =
  | { code: string; spelling: "chars" | "words" }
  | { error: "length" | "character" }
  | { error: "count" }
  | { error: "word"; position: number }
  | { error: "check" };

const WORD_SEPARATORS = /(?:%20|[-_.,\s])+/;

/**
 * Reads a code in either spelling (docs/plans/short-links.md, decisions 1, 2): 12 symbols after normalisation = the character
 * spelling, else 6 words. Also takes a pasted short link (`https://host/#s.<code>`, `#s.<code>` or `s.<code>`). Nothing is derived
 * or sent. The word list loads lazily (dynamic import), only when the text is not a character code. Errors: "length" or
 * "character" (character spelling), "count", "word" with a position 1 to 6, "check" (word spelling).
 */
export async function parseCodeInput(input: string): Promise<CodeInput> {
  let text = input;
  const hash = text.indexOf("#");
  if (hash >= 0) text = text.slice(hash + 1);
  text = text.replace(/^\s*s\./i, "");
  const chars = normalizeCode(text);
  if ("code" in chars) return { code: formatCode(chars.code), spelling: "chars" };
  const tokens = text.normalize("NFKC").toLowerCase().split(WORD_SEPARATORS).filter((token) => token !== "");
  // Several plain-letter words that cannot be a 12-symbol code are a word attempt; anything else is a character attempt.
  const wordLike = tokens.length >= 2 && tokens.every((token) => /^[a-z]{3,}$/.test(token));
  const letters = tokens.join("").length;
  if (tokens.length === 6 || (wordLike && letters > CODE_LENGTH)) {
    const { parseWords } = await import("./code-words");
    const parsed = await parseWords(text);
    return "code" in parsed ? { code: parsed.code, spelling: "words" } : parsed;
  }
  return chars;
}
