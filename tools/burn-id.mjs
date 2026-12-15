#!/usr/bin/env node
// Deletes a stored secret by id, for abuse reports (docs/plans/file-transfer.md A-11). No dependencies, Node 22+.
//
//   node tools/burn-id.mjs <origin> <id-or-link>
//
// <id-or-link> is the 22-character id, or a link or `<id>.<key>`, `<fmt>.<id>` or `<fmt>.<id>.<key>` fragment (fmt = 2, 2f, 2p, 2fp) from which only the id is taken.
// The key is never printed, logged or sent: it is dropped as soon as the id is cut out. The script sends
// POST <origin>/api/secrets/<id>/reveal, which deletes the row, and throws the answer away (it is encrypted anyway).
// Prints `deleted` (200) or `not stored` (404). Exit codes: 0 either answer, 2 usage, 5 network or server error.
// It works for the hosted site and any self-hosted instance. Never open a reported link with its key.
//
// Short links (docs/plans/short-links.md): `s.<code>`, `#s.<code>`, a link with `#s.<code>` or a bare 12-character code
// (xxxx-xxxx-xxxx, any case, o/i/l read as 0/1/1) are turned into the two ids a code names (without and with a passphrase,
// PBKDF2 600,000 rounds then HKDF, as src/web/short-code.ts) and only those ids are sent, one reveal each. The code is also
// the key, so it is never printed or sent, and the blob is never fetched or opened (the answer is thrown away). The 6-word
// spelling works too: the list is read from src/web/wordlist.ts of this checkout (the format's own copy, so they cannot drift)
// and the check bits are verified as parseWords does (exact words and 4-letter beginnings; the homophone aliases of the page
// are not read here, so copy the words as shown). Prints `deleted` if either id was stored.

import { createHash, hkdfSync, pbkdf2Sync } from "node:crypto";
import { readFileSync } from "node:fs";

// Same pattern as ID_PATTERN in src/shared/limits.ts (a test keeps them equal).
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

const FORMAT_PATTERN = /^2f?p?$/;

function usage(message) {
  console.error(`burn-id: ${message}`);
  console.error("usage: node tools/burn-id.mjs <origin> <id-or-link>");
  process.exit(2);
}

/** The id inside an id, a link, `<id>.<key>` or `<format>.<id>.<key>`; null if there is none. Never returns the key. */
function extractId(input) {
  let fragment = input.trim();
  if (fragment.includes("://")) {
    try {
      fragment = new URL(fragment).hash;
    } catch {
      return null;
    }
  }
  fragment = fragment.replace(/^#/, "");
  let parts = fragment.split(".");
  // A leading format marker (2, 2f, 2p, 2fp) is dropped; reporters may also have removed the key (`2f.<id>`).
  if (parts.length > 1 && FORMAT_PATTERN.test(parts[0])) parts = parts.slice(1);
  const id = parts.length === 1 || parts.length === 2 ? parts[0] : "";
  return ID_PATTERN.test(id) ? id : null;
}

const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** The 12 symbols of a code in the character spelling, or null. */
function normalizeCode(text) {
  const symbols = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/%20/g, "")
    .replace(/[-_\s]/g, "")
    .replace(/o/g, "0")
    .replace(/[il]/g, "1");
  return symbols.length === 12 && [...symbols].every((ch) => CODE_ALPHABET.includes(ch)) ? symbols : null;
}

let wordList = null;
/** The 2,048 words of the format, from the repo's own module (a template string, one or more per line). */
function loadWordList() {
  if (wordList === null) {
    const source = readFileSync(new URL("../src/web/wordlist.ts", import.meta.url), "utf8");
    const body = /const TEXT = `([^`]*)`/.exec(source)?.[1] ?? "";
    wordList = body.trim().split(/\s+/);
    if (wordList.length !== 2048) usage("src/web/wordlist.ts does not hold 2,048 words; run this tool from a complete checkout");
  }
  return wordList;
}

/** The 12 symbols of the code spelled as 6 words, or `{ error }`: count, word N, or check (as parseWords in src/web/code-words.ts). */
function symbolsOfWords(text) {
  const tokens = text.normalize("NFKC").toLowerCase().split(/(?:%20|[-_.,\s])+/).filter((token) => token !== "");
  if (tokens.length !== 6) return { error: "a code made of words has 6 words" };
  const list = loadWordList();
  let value = 0n;
  for (let i = 0; i < 6; i++) {
    let index = list.indexOf(tokens[i]);
    if (index < 0 && tokens[i].length >= 4 && /^[a-z]+$/.test(tokens[i])) index = list.findIndex((word) => word.slice(0, 4) === tokens[i].slice(0, 4));
    if (index < 0) return { error: `word ${i + 1} is not in the word list` };
    value = (value << 11n) | BigInt(index);
  }
  const code = value >> 6n;
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(code);
  const check = createHash("sha256").update(Buffer.concat([Buffer.from("onetime short v1 check", "ascii"), bytes])).digest()[0] >> 2;
  if (check !== Number(value & 63n)) return { error: "these words do not fit together; ask the reporter to check them" };
  let symbols = "";
  for (let i = 11; i >= 0; i--) symbols += CODE_ALPHABET[Number((code >> BigInt(5 * i)) & 31n)];
  return { symbols };
}

/** The two ids a code names, derived locally: without and with a passphrase. */
function idsOfCode(symbols) {
  let value = 0n;
  for (const ch of symbols) value = (value << 5n) | BigInt(CODE_ALPHABET.indexOf(ch));
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(value);
  const secret = pbkdf2Sync(bytes, Buffer.from("onetime short v1", "ascii"), 600000, 32, "sha256");
  const id = (info) => Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), Buffer.from(info, "ascii"), 16)).toString("base64url");
  return [id("onetime short v1 id"), id("onetime short v1 id passphrase")];
}

/** `{ ids }` for a short code in a link, `s.` form or bare; null if the input is not one; exits 2 for an `s.` form that cannot be read. */
function extractCodeIds(input) {
  let fragment = input.trim();
  const hasScheme = fragment.includes("://");
  if (hasScheme) {
    try {
      fragment = new URL(fragment).hash;
    } catch {
      return null;
    }
  }
  fragment = fragment.replace(/^#/, "");
  const prefixed = /^s\./i.test(fragment);
  if (!prefixed && (hasScheme || extractId(input) !== null)) return null;
  let text = prefixed ? fragment.slice(2) : fragment;
  try {
    text = decodeURIComponent(text);
  } catch {
    // keep the text as it is
  }
  let symbols = normalizeCode(text);
  if (symbols === null) {
    // Six words are tried when the text is an `s.` form or has no other shape (a bare id would have been taken above).
    const tokens = text.split(/(?:%20|[-_.,\s])+/).filter((token) => token !== "");
    if (prefixed || (tokens.length >= 5 && tokens.every((token) => /^[A-Za-z]{3,}$/.test(token)))) {
      const words = symbolsOfWords(text);
      if ("error" in words) usage(`that short code cannot be read: ${words.error}`);
      symbols = words.symbols;
    } else return null;
  }
  return idsOfCode(symbols);
}

const [originArg, input, ...rest] = process.argv.slice(2);
if (originArg === undefined || input === undefined || rest.length > 0) usage("expected an origin and an id or link");

let origin;
try {
  const url = new URL(originArg);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("scheme");
  origin = url.origin;
} catch {
  usage("the origin must be an https URL (http only for localhost and 127.0.0.1)");
}

const codeIds = extractCodeIds(input);
const id = codeIds === null ? extractId(input) : null;
if (codeIds === null && id === null) usage("that is not a secret id or link");

/** Deletes one id; returns the HTTP status and throws the body away. */
async function burn(target) {
  const response = await fetch(`${origin}/api/secrets/${target}/reveal`, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  await response.body?.cancel().catch(() => {});
  return response.status;
}

try {
  const statuses = [];
  for (const target of codeIds ?? [id]) statuses.push(await burn(target));
  const other = statuses.find((status) => status !== 200 && status !== 404);
  if (other !== undefined) {
    console.error(`burn-id: the server answered ${other}`);
    process.exit(5);
  }
  console.log(statuses.includes(200) ? "deleted" : "not stored");
} catch {
  console.error("burn-id: could not reach the server");
  process.exit(5);
}
