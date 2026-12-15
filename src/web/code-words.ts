import { CODE_ALPHABET, CODE_LENGTH, codeBytes, formatCode } from "./short-code";
import { WORDLIST } from "./wordlist";

/**
 * The 6-word spelling of a short-link code (docs/plans/short-links.md, decision 2). 6 x 11 bits = the 60 code bits followed by
 * a 6-bit check: `W = (C << 6) | check`, word i (0 to 5) = bits 65 - 11i .. 55 - 11i of W. DOM-free; the list is a separate
 * module so a page can load it lazily.
 */

const CHECK_LABEL = new TextEncoder().encode("onetime short v1 check");
const WORD_COUNT = 6;

/**
 * Homophones and spelling variants that are not list words, read as the list word they sound like. Reading only, not part of
 * the format, may grow. Rule (test-enforced): an alias is never a list word, never exactly the first 4 letters of one (a partial word
 * typed by hand, e.g. `pare` for `parent`), is not redundant (its first 4 letters do not already complete to its target) and maps to
 * exactly one word. An alias wins over prefix completion, so `creak` reads as `creek`, not `cream`.
 */
export const ALIASES: Readonly<Record<string, string>> = Object.freeze({
  // the four BIP39 words that were replaced
  write: "right",
  rite: "right",
  pear: "pair",
  piece: "peace",
  wear: "where",
  ware: "where",
  // homophones of list words
  won: "one",
  ate: "eight",
  our: "hour",
  heir: "air",
  aye: "eye",
  isle: "aisle",
  bawl: "ball",
  bass: "base",
  beech: "beach",
  blew: "blue",
  bored: "board",
  bred: "bread",
  berth: "birth",
  see: "sea",
  cell: "sell",
  cents: "sense",
  cede: "seed",
  serial: "cereal",
  sealing: "ceiling",
  cheque: "check",
  chews: "choose",
  coarse: "course",
  corps: "core",
  creak: "creek",
  crews: "cruise",
  crewel: "cruel",
  dear: "deer",
  flea: "flee",
  flour: "flower",
  foreword: "forward",
  gait: "gate",
  grate: "great",
  gilt: "guilt",
  hare: "hair",
  whole: "hole",
  hoarse: "horse",
  higher: "hire",
  idol: "idle",
  genes: "jeans",
  quay: "key",
  knight: "night",
  no: "know",
  knows: "nose",
  knead: "need",
  male: "mail",
  made: "maid",
  mane: "main",
  mien: "mean",
  meet: "meat",
  mettle: "metal",
  mourning: "morning",
  paws: "pause",
  poll: "pole",
  prays: "praise",
  pried: "pride",
  plait: "plate",
  prophet: "profit",
  reign: "rain",
  rein: "rain",
  rays: "raise",
  raze: "raise",
  reel: "real",
  rows: "rose",
  rode: "road",
  root: "route",
  sale: "sail",
  seen: "scene",
  sighed: "side",
  site: "sight",
  cite: "sight",
  sine: "sign",
  sole: "soul",
  son: "sun",
  stake: "steak",
  steal: "steel",
  suite: "sweet",
  teem: "team",
  their: "there",
  tied: "tide",
  tow: "toe",
  too: "two",
  to: "two",
  ewe: "you",
  yew: "you",
  weigh: "way",
  waist: "waste",
  waive: "wave",
  whether: "weather",
  wail: "whale",
  whine: "wine",
  would: "wood",
  whirled: "world",
  wring: "ring",
  rap: "wrap",
  stares: "stairs",
  mussel: "muscle",
  urn: "earn",
  guerrilla: "gorilla",
  cache: "cash",
  // spelling variants
  yoghurt: "yogurt",
  artifact: "artefact",
  ok: "okay",
  mum: "mom",
});

const PREFIXES = new Map(WORDLIST.map((word, index) => [word.slice(0, 4), index] as const));
const INDEX = new Map(WORDLIST.map((word, index) => [word, index] as const));

/** The top 6 bits of SHA-256("onetime short v1 check" followed by the 8 code bytes). */
async function checkBits(bytes: Uint8Array<ArrayBuffer>): Promise<number> {
  const input = new Uint8Array(CHECK_LABEL.length + bytes.length);
  input.set(CHECK_LABEL, 0);
  input.set(bytes, CHECK_LABEL.length);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input))[0]! >> 2;
}

/** The 6 words of a code (canonical `xxxx-xxxx-xxxx` or its 12 symbols). Throws if it is not a code. */
export async function toWords(code: string): Promise<string[]> {
  const bytes = codeBytes(code);
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  value = (value << 6n) | BigInt(await checkBits(bytes));
  return Array.from({ length: WORD_COUNT }, (_, i) => WORDLIST[Number((value >> BigInt(55 - 11 * i)) & 0x7ffn)]!);
}

export type ParsedWords = { code: string } | { error: "count" } | { error: "word"; position: number } | { error: "check" };

/** The list index a typed word stands for: an exact word, an alias, or the list word with the same first 4 letters; -1 if none. */
function lookup(token: string): number {
  const exact = INDEX.get(token);
  if (exact !== undefined) return exact;
  const alias = ALIASES[token];
  if (alias !== undefined) return INDEX.get(alias) ?? -1;
  return token.length >= 4 && /^[a-z]+$/.test(token) ? (PREFIXES.get(token.slice(0, 4)) ?? -1) : -1;
}

/**
 * Reads the word spelling: NFKC, lower case, words split on runs of `-`, `_`, `.`, `,`, whitespace or `%20`; exactly 6 of them.
 * An unknown word is reported with its position (1 to 6) and a word list mismatch of the check bits as "check", both before
 * anything is derived or sent. On success: the canonical code.
 */
export async function parseWords(input: string): Promise<ParsedWords> {
  const tokens = input
    .normalize("NFKC")
    .toLowerCase()
    .split(/(?:%20|[-_.,\s])+/)
    .filter((token) => token !== "");
  if (tokens.length !== WORD_COUNT) return { error: "count" };
  let value = 0n;
  for (let i = 0; i < WORD_COUNT; i++) {
    const index = lookup(tokens[i]!);
    if (index < 0) return { error: "word", position: i + 1 };
    value = (value << 11n) | BigInt(index);
  }
  const codeValue = value >> 6n;
  const bytes = new Uint8Array(8);
  let rest = codeValue;
  for (let i = 7; i >= 0; i--) {
    bytes[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  if ((await checkBits(bytes)) !== Number(value & 63n)) return { error: "check" };
  return { code: formatCode(symbolsOf(codeValue)) };
}

function symbolsOf(value: bigint): string {
  let symbols = "";
  for (let i = CODE_LENGTH - 1; i >= 0; i--) symbols += CODE_ALPHABET[Number((value >> BigInt(5 * i)) & 31n)];
  return symbols;
}

