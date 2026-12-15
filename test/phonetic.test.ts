import { describe, expect, it } from "vitest";
import { CODE_ALPHABET } from "../src/web/short-code";
import { DIGIT_WORDS, NATO_WORDS, spellAloud, spellGroups } from "../src/web/phonetic";

describe("spellAloud", () => {
  it("spells the documented example group by group, digits as words", () => {
    expect(spellAloud("k7mq-x2fp-9dtw")).toEqual(["kilo seven mike quebec", "x-ray two foxtrot papa", "nine delta tango whiskey"]);
  });

  it("has one distinct word for every symbol of the alphabet and no other", () => {
    const words = [...CODE_ALPHABET].map((ch) => (/\d/.test(ch) ? DIGIT_WORDS[Number(ch)] : NATO_WORDS[ch]));
    expect(words.every((w) => typeof w === "string" && w.length > 0)).toBe(true);
    expect(new Set(words).size).toBe(32);
    expect(Object.keys(NATO_WORDS).sort().join("")).toBe([...CODE_ALPHABET].filter((c) => /[a-z]/.test(c)).sort().join(""));
  });

  it("accepts the 12 symbols without hyphens and refuses anything that is not a code", () => {
    expect(spellAloud("0000zzzz1111")).toEqual(["zero zero zero zero", "zulu zulu zulu zulu", "one one one one"]);
    for (const bad of ["", "k7mq-x2fp", "K7MQ-X2FP-9DTW", "k7mq-x2fp-9dtu", "k7mq-x2fp-9dtw-0"]) expect(() => spellAloud(bad)).toThrow();
  });
});

describe("spellGroups", () => {
  it("is the code in three groups, for reading letter by letter", () => {
    expect(spellGroups("k7mqx2fp9dtw")).toEqual(["k7mq", "x2fp", "9dtw"]);
  });
});
