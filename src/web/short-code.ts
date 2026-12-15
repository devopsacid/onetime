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
