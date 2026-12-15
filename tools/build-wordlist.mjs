#!/usr/bin/env node
// Dev-only: builds src/web/wordlist.ts from the BIP39 English word list (docs/plans/short-links.md, decision 2).
// Not part of any build. Usage:
//   node tools/build-wordlist.mjs <english.txt> [--cmudict <cmudict.dict>] [--out <file>] [--check]
// english.txt is https://github.com/bitcoin/bips/blob/master/bip-0039/english.txt (MIT); its SHA-256 is pinned below.
// --cmudict (optional, https://github.com/cmusphinx/cmudict, any copy) also checks that no two words of the final list sound alike
//   and that no replacement sounds like another word of the list. --check compares the result with the existing module instead of writing.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BIP39_SHA256 = "2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda";

// Old word -> replacement, each keeping its slot (the list is not re-sorted).
// 1. write, pear, piece, wear have a homophone in the list (right, pair, peace, where).
// 2. win sounds like when for speakers who merge "wh" and "w".
// 3. Words that read badly next to someone's secret or when said aloud in public (owner decision 2026-12-15), and satoshi (a crypto name).
// Replacements are common, neutral English nouns, 5 to 7 letters, not homophones or one-letter variants of any word of the list,
// keep every 4-letter prefix unique and are nothing negative, violent or crypto-specific. The retired words are dropped from
// reading entirely: they are not aliases, and none of them shares its first 4 letters with a list word (test-enforced), so they
// are reported as unknown words and never read as another word.
export const REPLACEMENTS = {
  write: "yogurt", pear: "pickle", piece: "parcel", wear: "lantern",
  win: "umpire",
  abuse: "tulip", accuse: "pajama", addict: "trowel", alcohol: "wombat", assault: "banjo", bomb: "oatmeal", bullet: "zipper",
  destroy: "jigsaw", dumb: "nutmeg", evil: "teapot", gun: "lagoon", horror: "lilac", nasty: "plaza", pistol: "salsa", rifle: "goblet",
  riot: "kimono", shoot: "pasta", ugly: "koala", satoshi: "walrus",
};

export const sha256 = (words) => createHash("sha256").update(words.join("\n") + "\n").digest("hex");

export function buildList(bip39Text) {
  if (createHash("sha256").update(bip39Text).digest("hex") !== BIP39_SHA256) throw new Error("english.txt is not the BIP39 English list");
  const original = bip39Text.trim().split("\n");
  if (original.length !== 2048) throw new Error("expected 2048 words");
  const words = original.map((word) => REPLACEMENTS[word] ?? word);
  if (Object.keys(REPLACEMENTS).some((word) => !original.includes(word))) throw new Error("a replaced word is not in the list");
  const prefixes = new Set(words.map((word) => word.slice(0, 4)));
  if (new Set(words).size !== 2048 || prefixes.size !== 2048) throw new Error("words or 4-letter prefixes are not unique");
  for (const word of words) if (!/^[a-z]{3,8}$/.test(word)) throw new Error(`bad word ${word}`);
  for (const word of Object.values(REPLACEMENTS)) if (!/^[a-z]{3,7}$/.test(word)) throw new Error(`bad replacement ${word}`);
  return { original, words };
}

function checkSound(words, cmudictText) {
  const prons = new Map();
  for (const line of cmudictText.split("\n")) {
    const m = /^([a-z]+?)(\(\d+\))? (.*)$/.exec(line);
    if (!m) continue;
    if (!prons.has(m[1])) prons.set(m[1], []);
    prons.get(m[1]).push(m[3].replace(/[012]/g, ""));
  }
  const byPron = new Map();
  for (const word of words) for (const p of prons.get(word) ?? []) byPron.set(p, [...(byPron.get(p) ?? []), word]);
  const same = [...byPron.values()].filter((group) => new Set(group).size > 1).map((group) => [...new Set(group)].join("/"));
  const unknown = words.filter((word) => !prons.has(word));
  const edits = (a, b) => {
    // Levenshtein distance of two strings, used for the one-letter-variant check of the replacements.
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 0; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  const close = Object.values(REPLACEMENTS).flatMap((r) => words.filter((w) => w !== r && edits(r, w) <= 1).map((w) => `${r}/${w}`));
  return { same, unknown, close };
}

export function moduleSource(words) {
  const rows = [];
  for (let i = 0; i < words.length; i += 12) rows.push(words.slice(i, i + 12).join(" "));
  return `/**
 * The 2,048 words of the short-link spelling (docs/plans/short-links.md, decision 2). Part of the format: index i = 11 bits.
 * It is the BIP39 English word list (https://github.com/bitcoin/bips/blob/master/bip-0039/english.txt, MIT) with
 * slots replaced (${Object.keys(REPLACEMENTS).length}): ${Object.entries(REPLACEMENTS).map(([from, to]) => `${from} -> ${to}`).join(", ")}.
 * The list has no two words that sound alike and no word that reads badly next to a secret.
 * Generated by tools/build-wordlist.mjs; do not edit by hand. test/node/code-words.test.ts pins the SHA-256 of the list
 * (${sha256(words)}).
 *
 * BIP39 is licensed under the MIT License (BIP-0039, Marek Palatinus, Pavol Rusnak, Aaron Voisine, Sean Bowe):
 * permission is granted, free of charge, to use, copy, modify and distribute the word list, provided this notice is kept;
 * it is provided "as is" without warranty of any kind.
 */
const TEXT = \`
${rows.join("\n")}
\`;

export const WORDLIST: readonly string[] = Object.freeze(TEXT.trim().split(/\\s+/));
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const input = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && args[i - 1] !== "--check"));
  if (!input) {
    console.error("usage: node tools/build-wordlist.mjs <english.txt> [--cmudict <file>] [--out <file>] [--check]");
    process.exit(2);
  }
  const { words } = buildList(readFileSync(input, "utf8"));
  const out = opt("--out") ?? fileURLToPath(new URL("../src/web/wordlist.ts", import.meta.url));
  if (opt("--cmudict")) {
    const { same, unknown, close } = checkSound(words, readFileSync(opt("--cmudict"), "utf8"));
    console.log(`words that sound alike (cmudict): ${same.join(", ") || "none"}`);
    console.log(`replacements one letter from another word: ${close.join(", ") || "none"}`);
    console.log(`not in cmudict: ${unknown.join(", ") || "none"}`);
  }
  const source = moduleSource(words);
  if (args.includes("--check")) {
    const same = readFileSync(out, "utf8") === source;
    console.log(same ? "wordlist.ts is up to date" : "wordlist.ts differs");
    process.exit(same ? 0 : 1);
  }
  writeFileSync(out, source);
  console.log(`wrote ${out}\nSHA-256 of the list: ${sha256(words)}`);
}
