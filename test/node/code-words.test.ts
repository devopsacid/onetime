import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ALIASES, parseWords, toWords } from "../../src/web/code-words";
import { codeBytes, generateCode } from "../../src/web/short-code";
import { WORDLIST } from "../../src/web/wordlist";

// Frozen on purpose: the list is part of the format (docs/plans/short-links.md, decision 2). A change means format s2.
const LIST_SHA256 = "02510d84cbf97b23641f79340ba3d02f8941de1f36bca3f2f21baf97d67849e3";
const REPLACED_SLOTS: Array<[number, string, string]> = [
  // [BIP39 English index, BIP39 word, replacement]. write, pear, piece, wear: homophones of right, pair, peace, where.
  [2036, "write", "yogurt"],
  [1296, "pear", "pickle"],
  [1315, "piece", "parcel"],
  [1987, "wear", "lantern"],
  // win sounds like when for speakers who merge "wh" and "w".
  [2010, "win", "umpire"],
  // Words that read badly next to a secret or aloud in public, and a crypto name (owner decision 2026-12-15).
  [9, "abuse", "tulip"],
  [13, "accuse", "pajama"],
  [26, "addict", "trowel"],
  [48, "alcohol", "wombat"],
  [108, "assault", "banjo"],
  [201, "bomb", "oatmeal"],
  [241, "bullet", "zipper"],
  [481, "destroy", "jigsaw"],
  [543, "dumb", "nutmeg"],
  [623, "evil", "teapot"],
  [831, "gun", "lagoon"],
  [877, "horror", "lilac"],
  [1177, "nasty", "plaza"],
  [1323, "pistol", "salsa"],
  [1485, "rifle", "goblet"],
  [1489, "riot", "kimono"],
  [1588, "shoot", "pasta"],
  [1888, "ugly", "koala"],
  [1531, "satoshi", "walrus"],
];
const RETIRED = REPLACED_SLOTS.map(([, old]) => old);

// ---- An independent implementation of the 6-word spelling with node:crypto (index i = bits 65-11i .. 55-11i of (C << 6) | check). ----
function refCheck(code: string): number {
  const bytes = Buffer.from(codeBytes(code));
  return createHash("sha256").update(Buffer.concat([Buffer.from("onetime short v1 check", "ascii"), bytes])).digest()[0]! >> 2;
}
function refWords(code: string): string[] {
  const value = (BigInt("0x" + Buffer.from(codeBytes(code)).toString("hex")) << 6n) | BigInt(refCheck(code));
  return Array.from({ length: 6 }, (_, i) => WORDLIST[Number((value >> BigInt(55 - 11 * i)) & 0x7ffn)]!);
}

describe("the frozen word list", () => {
  it("has 2,048 words, 3 to 8 letters, lower case, all different", () => {
    expect(WORDLIST.length).toBe(2048);
    expect(new Set(WORDLIST).size).toBe(2048);
    for (const word of WORDLIST) expect(word).toMatch(/^[a-z]{3,8}$/);
  });

  it("is pinned by its SHA-256 (one word per line, a final newline)", () => {
    expect(createHash("sha256").update(WORDLIST.join("\n") + "\n").digest("hex")).toBe(LIST_SHA256);
  });

  it("has unique first-4-letter prefixes", () => {
    expect(new Set(WORDLIST.map((word) => word.slice(0, 4))).size).toBe(2048);
  });

  it("is sorted except for the four replaced slots, which keep their place", () => {
    const replaced = new Set(REPLACED_SLOTS.map(([slot]) => slot));
    for (const [slot, , replacement] of REPLACED_SLOTS) expect(WORDLIST[slot]).toBe(replacement);
    const rest = WORDLIST.filter((_, i) => !replaced.has(i));
    expect([...rest].sort()).toEqual(rest);
    for (const retired of RETIRED) expect(WORDLIST).not.toContain(retired);
    for (const kept of ["right", "pair", "peace", "where"]) expect(WORDLIST).toContain(kept);
    expect(WORDLIST[0]).toBe("abandon");
    expect(WORDLIST[2047]).toBe("zoo");
  });
});

describe("retired words", () => {
  it("are neither aliases nor readable as another word (the first 4 letters match no list word)", async () => {
    const prefixes = new Set(WORDLIST.map((word) => word.slice(0, 4)));
    for (const old of RETIRED.filter((word) => !["write", "pear", "piece", "wear"].includes(word))) {
      expect(Object.keys(ALIASES), old).not.toContain(old);
      expect(prefixes.has(old.slice(0, 4)), `${old} would complete to a list word`).toBe(false);
      expect(await parseWords(`${old} episode pen uncle resemble total`), old).toEqual({ error: "word", position: 1 });
    }
  });
});

describe("aliases", () => {
  const prefixes = new Set(WORDLIST.map((word) => word.slice(0, 4)));
  it("map to one list word each, are never list words, never a 4-letter word beginning, and are not redundant", () => {
    for (const [alias, target] of Object.entries(ALIASES)) {
      expect(alias, alias).toMatch(/^[a-z]{2,10}$/);
      expect(WORDLIST, `${alias} is a list word`).not.toContain(alias);
      expect(WORDLIST, `${alias} -> ${target}`).toContain(target);
      expect(alias.length === 4 && prefixes.has(alias), `${alias} is the beginning of a list word`).toBe(false);
      const completes = alias.length >= 4 ? WORDLIST.find((word) => word.slice(0, 4) === alias.slice(0, 4)) : undefined;
      expect(completes, `${alias} already completes to ${target}`).not.toBe(target);
    }
  });
  it("cover the four replaced homophones and one-member pairs", () => {
    expect(ALIASES).toMatchObject({ write: "right", pear: "pair", piece: "peace", wear: "where", won: "one", yoghurt: "yogurt" });
    expect(Object.keys(ALIASES).length).toBeGreaterThanOrEqual(60);
  });
});

describe("toWords", () => {
  it("reproduces the independent implementation for fixed codes", async () => {
    for (const code of ["0000-0000-0000", "zzzz-zzzz-zzzz", "k7mq-x2fp-9dtw"]) expect(await toWords(code)).toEqual(refWords(code));
  });

  it("has check bits 22, 40 and 46 for the three vectors of the plan", () => {
    expect(refCheck("0000-0000-0000")).toBe(22);
    expect(refCheck("zzzz-zzzz-zzzz")).toBe(40);
    expect(refCheck("k7mq-x2fp-9dtw")).toBe(46);
  });

  it("gives these words for the plan's vectors with the frozen list", async () => {
    expect((await toWords("0000-0000-0000")).join("-")).toBe("abandon-abandon-abandon-abandon-abandon-actress");
    expect((await toWords("zzzz-zzzz-zzzz")).join("-")).toBe("zoo-zoo-zoo-zoo-zoo-wonder");
    expect((await toWords("k7mq-x2fp-9dtw")).join("-")).toBe("okay-episode-pen-uncle-resemble-total");
  });

  it("matches the independent implementation for random codes", async () => {
    for (let i = 0; i < 100; i++) {
      const code = generateCode();
      expect(await toWords(code), code).toEqual(refWords(code));
    }
  });

  it("rejects a string that is not a code", async () => {
    await expect(toWords("k7mq-x2fp")).rejects.toThrow();
  });
});

describe("parseWords", () => {
  const vector = "okay-episode-pen-uncle-resemble-total";
  const ok = { code: "k7mq-x2fp-9dtw" };

  it("round-trips random codes", async () => {
    for (let i = 0; i < 100; i++) {
      const code = generateCode();
      const words = await toWords(code);
      expect(await parseWords(words.join("-")), code).toEqual({ code });
    }
  });

  it.each([
    ["hyphens", vector],
    ["spaces", "okay episode pen uncle resemble total"],
    ["upper case and mixed", "Okay EPISODE Pen uncle ResemBle total"],
    ["underscores, dots and commas", "okay_episode.pen,uncle , resemble;".replace(";", "") + "_total"],
    ["lines and tabs", "okay\nepisode\tpen\r\nuncle resemble   total"],
    ["%20 as pasted from a URL", "okay%20episode%20pen%20uncle%20resemble%20total"],
    ["leading and trailing separators", "  -okay-episode-pen-uncle-resemble-total- "],
    ["full-width letters (NFKC)", "ｏｋａｙ－ｅｐｉｓｏｄｅ－ｐｅｎ－ｕｎｃｌｅ－ｒｅｓｅｍｂｌｅ－ｔｏｔａｌ"],
  ])("accepts %s", async (_name, input) => {
    expect(await parseWords(input)).toEqual(ok);
  });

  it("completes a word from its first 4 letters (also with a wrong tail)", async () => {
    expect(await parseWords("okay epis pen uncl resem total")).toEqual(ok);
    expect(await parseWords("okay episode pen uncle reseble total")).toEqual(ok);
    expect(await parseWords("okay episxyz pen uncle resemble total")).toEqual(ok);
  });

  it("does not complete from fewer than 4 letters", async () => {
    expect(await parseWords("okay episode pe uncle resemble total")).toEqual({ error: "word", position: 3 });
    expect(await parseWords("oka episode pen uncle resemble total")).toEqual({ error: "word", position: 1 });
  });

  it("reads an alias for a homophone, also for the replaced words", async () => {
    const code = await findCodeWith("right");
    const w = await toWords(code);
    expect(await parseWords(w.map((x) => (x === "right" ? "write" : x)).join(" "))).toEqual({ code });
  });

  it("reports the position (1 to 6) of the first unknown word", async () => {
    expect(await parseWords("okay episode xyzzy uncle resemble total")).toEqual({ error: "word", position: 3 });
    expect(await parseWords("okay episode pen uncle resemble zzz")).toEqual({ error: "word", position: 6 });
    expect(await parseWords("qqqq episode pen unco resemble zzz")).toEqual({ error: "word", position: 1 });
    expect(await parseWords("okay 1pisode pen uncle resemble total")).toEqual({ error: "word", position: 2 });
  });

  it("reports a wrong number of words before looking at them", async () => {
    expect(await parseWords("")).toEqual({ error: "count" });
    expect(await parseWords("okay episode pen uncle resemble")).toEqual({ error: "count" });
    expect(await parseWords("okay episode pen uncle resemble total okay")).toEqual({ error: "count" });
    expect(await parseWords("xyzzy xyzzy")).toEqual({ error: "count" });
  });

  it("reports a check mismatch locally for most single-word changes", async () => {
    const words = await toWords("k7mq-x2fp-9dtw");
    let accepted = 0;
    for (const other of WORDLIST) {
      if (other === words[3]) continue;
      const result = await parseWords([...words.slice(0, 3), other, ...words.slice(4)].join(" "));
      if ("code" in result) {
        accepted++;
        expect(result.code).not.toBe("k7mq-x2fp-9dtw");
      } else {
        expect(result).toEqual({ error: "check" });
      }
    }
    // 63 of 64 changes are caught: about 32 of 2,047 pass.
    expect(accepted).toBeGreaterThan(5);
    expect(accepted).toBeLessThan(80);
  });

  it("rejects all-ones words (zoo x 6) because their check does not match", async () => {
    const result = await parseWords("zoo zoo zoo zoo zoo zoo");
    expect(result).toEqual({ error: "check" });
  });
});

async function findCodeWith(word: string): Promise<string> {
  for (let i = 0; i < 20000; i++) {
    const code = generateCode();
    if ((await toWords(code)).includes(word)) return code;
  }
  throw new Error("no code found");
}
