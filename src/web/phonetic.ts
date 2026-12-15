import { CODE_ALPHABET, CODE_LENGTH } from "./short-code";

/**
 * Saying a short code aloud (docs/plans/short-links.md, "Saying a link aloud"): the NATO spelling alphabet for letters and plain
 * words for digits. The alphabet of codes has no `i l o u`, so there is no "O or zero" question. DOM-free.
 */

export const DIGIT_WORDS: readonly string[] = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/** Only the letters that can be in a code. */
export const NATO_WORDS: Readonly<Record<string, string>> = {
  a: "alpha",
  b: "bravo",
  c: "charlie",
  d: "delta",
  e: "echo",
  f: "foxtrot",
  g: "golf",
  h: "hotel",
  j: "juliet",
  k: "kilo",
  m: "mike",
  n: "november",
  p: "papa",
  q: "quebec",
  r: "romeo",
  s: "sierra",
  t: "tango",
  v: "victor",
  w: "whiskey",
  x: "x-ray",
  y: "yankee",
  z: "zulu",
};

function symbolsOf(code: string): string {
  const symbols = code.replaceAll("-", "");
  if (symbols.length !== CODE_LENGTH || [...symbols].some((ch) => !CODE_ALPHABET.includes(ch))) throw new Error("Not a code");
  return symbols;
}

/** The three groups of four symbols, for reading letter by letter. */
export function spellGroups(code: string): string[] {
  const symbols = symbolsOf(code);
  return [symbols.slice(0, 4), symbols.slice(4, 8), symbols.slice(8)];
}

/** One line per group: `k7mq` -> `kilo seven mike quebec`. Takes the canonical code with or without hyphens. */
export function spellAloud(code: string): string[] {
  return spellGroups(code).map((group) =>
    [...group].map((ch) => (/\d/.test(ch) ? DIGIT_WORDS[Number(ch)]! : NATO_WORDS[ch]!)).join(" "),
  );
}
