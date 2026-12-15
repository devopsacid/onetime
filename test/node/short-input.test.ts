import { describe, expect, it } from "vitest";
import { toWords } from "../../src/web/code-words";
import { generateCode, parseCodeInput } from "../../src/web/short-code";

describe("parseCodeInput (either spelling)", () => {
  const code = "k7mq-x2fp-9dtw";
  it("reads the character spelling", async () => {
    expect(await parseCodeInput("K7MQ x2fp 9DTW")).toEqual({ code, spelling: "chars" });
  });
  it("reads the word spelling", async () => {
    expect(await parseCodeInput("Okay episode, pen uncle resemble total")).toEqual({ code, spelling: "words" });
  });
  it("round-trips random codes in both spellings", async () => {
    for (let i = 0; i < 30; i++) {
      const c = generateCode();
      expect(await parseCodeInput(c)).toEqual({ code: c, spelling: "chars" });
      expect(await parseCodeInput((await toWords(c)).join(" "))).toEqual({ code: c, spelling: "words" });
    }
  });
  it("tells the character errors apart", async () => {
    expect(await parseCodeInput("k7mq-x2fp-9dt")).toEqual({ error: "length" });
    expect(await parseCodeInput("k7mq-x2fp-9dtu")).toEqual({ error: "character" });
    expect(await parseCodeInput("")).toEqual({ error: "length" });
  });
  it("tells the word errors apart", async () => {
    expect(await parseCodeInput("okay episode pen uncle resemble")).toEqual({ error: "count" });
    expect(await parseCodeInput("okay episode pen uncle resemble total okay")).toEqual({ error: "count" });
    expect(await parseCodeInput("okay episode xyzzy uncle resemble total")).toEqual({ error: "word", position: 3 });
    expect(await parseCodeInput("okay episode pen uncle resemble woman")).toEqual({ error: "check" });
  });
  it("treats a pasted short link as its spelling", async () => {
    expect(await parseCodeInput("https://onetimepass.pages.dev/#s.k7mq-x2fp-9dtw")).toEqual({ code, spelling: "chars" });
    expect(await parseCodeInput("#s.okay-episode-pen-uncle-resemble-total")).toEqual({ code, spelling: "words" });
  });
});
