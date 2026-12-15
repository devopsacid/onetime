import { describe, expect, it, vi } from "vitest";
import { CODE_ALPHABET, codeBytes, formatCode, generateCode, normalizeCode } from "../../src/web/short-code";

// The alphabet is hard-coded here on purpose: it is part of the format (docs/plans/short-links.md, decision 1).
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

describe("alphabet", () => {
  it("is Crockford base32 without i l o u, 32 distinct symbols", () => {
    expect(CODE_ALPHABET).toBe(ALPHABET);
    expect(new Set(CODE_ALPHABET).size).toBe(32);
    for (const banned of "ilou") expect(CODE_ALPHABET).not.toContain(banned);
  });
});

describe("formatCode", () => {
  it("groups 12 symbols as xxxx-xxxx-xxxx", () => {
    expect(formatCode("k7mqx2fp9dtw")).toBe("k7mq-x2fp-9dtw");
  });
  it("rejects a string that is not 12 symbols of the alphabet", () => {
    expect(() => formatCode("k7mqx2fp9dt")).toThrow();
    expect(() => formatCode("k7mqx2fp9dtwz")).toThrow();
    expect(() => formatCode("k7mqx2fp9dtu")).toThrow();
    expect(() => formatCode("K7MQX2FP9DTW")).toThrow();
  });
});

describe("normalizeCode", () => {
  const ok = (input: string) => normalizeCode(input);
  it("accepts the canonical form and returns the 12 symbols", () => {
    expect(ok("k7mq-x2fp-9dtw")).toEqual({ code: "k7mqx2fp9dtw" });
  });
  it.each([
    ["upper case", "K7MQ-X2FP-9DTW"],
    ["no separators", "k7mqx2fp9dtw"],
    ["spaces", "k7mq x2fp 9dtw"],
    ["underscores", "k7mq_x2fp_9dtw"],
    ["tabs and newlines", "k7mq\tx2fp\n9dtw"],
    ["leading and trailing space", "  k7mq-x2fp-9dtw \n"],
    ["a no-break space and an ideographic space", "k7mq x2fp　9dtw"],
    ["%20 (any case of hex, as pasted from a URL)", "k7mq%20x2fp%209dtw"],
    ["full-width characters (NFKC)", "ｋ７ｍｑ－ｘ２ｆｐ－９ｄｔｗ"],
    ["mixed separators", "k7mq - x2fp_9dtw"],
  ])("accepts %s", (_name, input) => {
    expect(ok(input)).toEqual({ code: "k7mqx2fp9dtw" });
  });

  it("maps o to 0 and i, l to 1 (any case)", () => {
    expect(ok("oooo-oooo-oooo")).toEqual({ code: "000000000000" });
    expect(ok("OOOO-OOOO-OOOO")).toEqual({ code: "000000000000" });
    expect(ok("iiii-llll-IIII")).toEqual({ code: "111111111111" });
    expect(ok("k7mq-x2fp-9dtl")).toEqual({ code: "k7mqx2fp9dt1" });
  });

  it("rejects u (and v is fine)", () => {
    expect(ok("k7mq-x2fp-9dtu")).toEqual({ error: "character" });
    expect(ok("vvvv-vvvv-vvvv")).toEqual({ code: "vvvvvvvvvvvv" });
  });

  it.each(["k7mq-x2fp-9dt!", "k7mq-x2fp-9dt?", "k7mq-x2fp-9dt/", "k7mq-x2fp-9dté", "k7mq-x2fp-9dt.", "k7mq-x2fp-9dt\u0000"])(
    "reports a character that cannot be in a code: %j",
    (input) => {
      expect(ok(input)).toEqual({ error: "character" });
    },
  );

  it.each(["", "   ", "----", "k7mq-x2fp-9dt", "k7mq-x2fp-9dtwz", "k7mq-x2fp-9dtw-k7mq"])("reports a wrong length: %j", (input) => {
    expect(ok(input)).toEqual({ error: "length" });
  });

  it("checks the characters before the length", () => {
    expect(ok("k7mq-u")).toEqual({ error: "character" });
  });

  it("is idempotent on its own output through formatCode", () => {
    const result = ok("K7MQ x2fp 9DTW");
    expect(result).toEqual({ code: "k7mqx2fp9dtw" });
    expect(ok(formatCode("k7mqx2fp9dtw"))).toEqual(result);
  });
});

describe("codeBytes", () => {
  it("is the 60-bit value as an unsigned 64-bit big-endian integer", () => {
    const hex = (code: string) => Buffer.from(codeBytes(code)).toString("hex");
    expect(hex("0000-0000-0000")).toBe("0000000000000000");
    expect(hex("zzzz-zzzz-zzzz")).toBe("0fffffffffffffff");
    expect(hex("k7mq-x2fp-9dtw")).toBe("099e97e89f64b75c");
    expect(hex("k7mqx2fp9dtw")).toBe("099e97e89f64b75c");
  });
  it("makes the first symbol the most significant", () => {
    expect(Buffer.from(codeBytes("1000-0000-0000")).toString("hex")).toBe("0080000000000000");
    expect(Buffer.from(codeBytes("0000-0000-0001")).toString("hex")).toBe("0000000000000001");
  });
  it("returns 8 bytes with the top 4 bits zero for any code", () => {
    for (let i = 0; i < 50; i++) {
      const bytes = codeBytes(generateCode());
      expect(bytes.length).toBe(8);
      expect(bytes[0]! & 0xf0).toBe(0);
    }
  });
  it("throws on anything that is not a code", () => {
    expect(() => codeBytes("k7mq-x2fp")).toThrow();
    expect(() => codeBytes("k7mq-x2fp-9dtu")).toThrow();
  });
});

describe("generateCode", () => {
  it("returns the canonical display form", () => {
    for (let i = 0; i < 50; i++) expect(generateCode()).toMatch(/^[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}$/);
  });

  it("takes 12 random bytes and keeps the low 5 bits of each (no bias, 256 is a multiple of 32)", () => {
    const spy = vi.spyOn(crypto, "getRandomValues").mockImplementation(((array: Uint8Array) => {
      array.set([0, 1, 31, 32, 33, 63, 64, 255, 128, 129, 200, 7]);
      return array;
    }) as never);
    try {
      const code = generateCode();
      const expected = [0, 1, 31, 0, 1, 31, 0, 31, 0, 1, 8, 7].map((v) => ALPHABET[v]).join("");
      expect(normalizeCode(code)).toEqual({ code: expected });
      expect(spy).toHaveBeenCalledTimes(1);
      expect((spy.mock.calls[0]![0] as Uint8Array).length).toBe(12);
    } finally {
      spy.mockRestore();
    }
  });

  it("uses all 60 bits: every bit of the code value is 0 and 1 in a sample, and symbols look uniform", () => {
    const ones = new Array<number>(60).fill(0);
    const symbols = new Array<number>(32).fill(0);
    const n = 3000;
    for (let i = 0; i < n; i++) {
      const code = generateCode();
      const bytes = codeBytes(code);
      const value = bytes.reduce((acc, b) => (acc << 8n) | BigInt(b), 0n);
      for (let bit = 0; bit < 60; bit++) if ((value >> BigInt(bit)) & 1n) ones[bit]!++;
      for (const ch of code.replaceAll("-", "")) symbols[ALPHABET.indexOf(ch)]!++;
    }
    for (let bit = 0; bit < 60; bit++) {
      // Binomial(3000, 0.5): mean 1500, sd about 27; 6 sd is a safe bound.
      expect(ones[bit]!, `bit ${bit}`).toBeGreaterThan(1500 - 165);
      expect(ones[bit]!, `bit ${bit}`).toBeLessThan(1500 + 165);
    }
    const expected = (n * 12) / 32; // 1125
    for (let s = 0; s < 32; s++) {
      expect(symbols[s]!, `symbol ${ALPHABET[s]}`).toBeGreaterThan(expected * 0.8);
      expect(symbols[s]!, `symbol ${ALPHABET[s]}`).toBeLessThan(expected * 1.2);
    }
  });

  it("does not repeat in a sample", () => {
    const seen = new Set(Array.from({ length: 500 }, () => generateCode()));
    expect(seen.size).toBe(500);
  });
});
