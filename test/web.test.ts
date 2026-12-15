import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY_PATTERN, MAX_SECRET_BYTES } from "../src/shared/limits";
import { fromBase64Url, toBase64Url } from "../src/web/base64url";
import { SecretTooLargeError, WRITE_FORMAT, createCodec, decryptSecret, encryptSecret } from "../src/web/crypto";
import { CHARSETS, generatePassword, generateToken, generateUuid, randomInt } from "../src/web/generate";
import { buildLink, buildShortLink, parseFragment, parseShortFragment } from "../src/web/link";
import { ApiError, createSecret, createShortSecret } from "../src/web/api";
import { lowerTtlSelection, pickTtlOption } from "../src/web/ttl";

describe("base64url", () => {
  it("round-trips every byte value without padding or URL-unsafe characters", () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    const text = toBase64Url(bytes);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(fromBase64Url(text)).toEqual(bytes);
  });
});

describe("crypto", () => {
  // The default exports write format 2 since deploy 2; `def` is the link key for what they make.
  const def = (key: string) => ({ key, format: WRITE_FORMAT, passphrase: false, file: false });
  const v2 = (key: string, passphrase = false, file = false) => ({ key, format: 2 as const, passphrase, file });
  // workerd refuses high PBKDF2 iteration counts; the real 600,000 path is proven in test/node/crypto-v2.test.ts.
  const codec = createCodec({ writeFormat: 2, pbkdf2Iterations: 1000 });

  it("round-trips unicode text", async () => {
    const text = "pässwörd 🔑\nline two";
    const { blob, key, format } = await encryptSecret(text);
    expect(key).toMatch(KEY_PATTERN);
    expect(format).toBe(WRITE_FORMAT);
    expect(WRITE_FORMAT).toBe(2);
    expect(await decryptSecret(blob, def(key))).toBe(text);
  });

  it("does not leave the plaintext in the blob", async () => {
    const { blob } = await encryptSecret("hunter2-hunter2-hunter2");
    expect(new TextDecoder().decode(blob)).not.toContain("hunter2");
  });

  it("uses a new key and IV each time", async () => {
    const a = await encryptSecret("same");
    const b = await encryptSecret("same");
    expect(a.key).not.toBe(b.key);
    expect(a.blob).not.toEqual(b.blob);
  });

  it("rejects a wrong key", async () => {
    const { blob } = await encryptSecret("secret");
    const other = await encryptSecret("secret");
    await expect(decryptSecret(blob, def(other.key))).rejects.toThrow();
  });

  it("rejects a tampered blob", async () => {
    const { blob, key } = await encryptSecret("secret");
    blob[blob.length - 1]! ^= 1;
    await expect(decryptSecret(blob, def(key))).rejects.toThrow();
  });

  it("rejects a malformed key", async () => {
    const { blob } = await encryptSecret("secret");
    await expect(decryptSecret(blob, def("short"))).rejects.toThrow("Invalid key");
  });

  it("enforces the size limit in bytes, not characters", async () => {
    await expect(encryptSecret("a".repeat(MAX_SECRET_BYTES))).resolves.toBeDefined();
    await expect(encryptSecret("a".repeat(MAX_SECRET_BYTES + 1))).rejects.toBeInstanceOf(SecretTooLargeError);
    await expect(encryptSecret("é".repeat(MAX_SECRET_BYTES / 2 + 1))).rejects.toBeInstanceOf(SecretTooLargeError);
  });

  it("format 2 round-trips in the Workers runtime, with and without a passphrase", async () => {
    const plain = await codec.encryptSecret("héllo");
    expect(plain.blob.length).toBe(286);
    expect(await codec.decryptSecret(plain.blob, v2(plain.key))).toBe("héllo");
    const guarded = await codec.encryptSecret("héllo", "correct horse");
    expect(await codec.decryptSecret(guarded.blob, v2(guarded.key, true), "correct horse")).toBe("héllo");
    await expect(codec.decryptSecret(guarded.blob, v2(guarded.key, true), "wrong horse!!")).rejects.toThrow();
  });
});

describe("generator", () => {
  it("randomInt stays in range and reaches every value", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const value = randomInt(7);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(7);
      seen.add(value);
    }
    expect(seen.size).toBe(7);
    expect(() => randomInt(0)).toThrow(RangeError);
  });

  it("password has the requested length and one character from each set", () => {
    for (let i = 0; i < 50; i++) {
      const password = generatePassword({
        length: 8,
        sets: ["lower", "upper", "digits", "symbols"],
        avoidLookalikes: false,
      });
      expect(password).toHaveLength(8);
      for (const set of Object.values(CHARSETS)) {
        expect([...password].some((char) => set.includes(char))).toBe(true);
      }
    }
  });

  it("password uses only the chosen sets", () => {
    expect(generatePassword({ length: 64, sets: ["digits"], avoidLookalikes: false })).toMatch(/^[0-9]{64}$/);
  });

  it("skips look-alike characters when asked", () => {
    for (let i = 0; i < 20; i++) {
      const password = generatePassword({ length: 128, sets: ["lower", "upper", "digits"], avoidLookalikes: true });
      expect(password).not.toMatch(/[Il1O0o]/);
    }
  });

  it("rejects bad password options", () => {
    expect(() => generatePassword({ length: 24, sets: [], avoidLookalikes: false })).toThrow(RangeError);
    expect(() => generatePassword({ length: 7, sets: ["lower"], avoidLookalikes: false })).toThrow(RangeError);
    expect(() => generatePassword({ length: 129, sets: ["lower"], avoidLookalikes: false })).toThrow(RangeError);
    expect(() => generatePassword({ length: 12.5, sets: ["lower"], avoidLookalikes: false })).toThrow(RangeError);
  });

  it("tokens have the right size and alphabet", () => {
    expect(generateToken(32, "hex")).toMatch(/^[0-9a-f]{64}$/);
    expect(generateToken(32, "base64url")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateToken(32, "hex")).not.toBe(generateToken(32, "hex"));
    expect(() => generateToken(8, "hex")).toThrow(RangeError);
    expect(() => generateToken(65, "hex")).toThrow(RangeError);
  });

  it("uuid is version 4", () => {
    expect(generateUuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("link", () => {
  const id = "A".repeat(22);
  const key = "b".repeat(43);

  it("builds and parses a v1 link, keeping id and key in the fragment", () => {
    const link = buildLink("https://example.test", { id, key, format: 1, passphrase: false, file: false });
    expect(link).toBe(`https://example.test/#${id}.${key}`);
    const url = new URL(link);
    expect(url.pathname).toBe("/");
    expect(url.search).toBe("");
    expect(parseFragment(url.hash)).toEqual({ id, key, format: 1, passphrase: false, file: false });
  });

  it("builds and parses the two v2 forms", () => {
    const plain = buildLink("https://example.test", { id, key, format: 2, passphrase: false, file: false });
    expect(plain).toBe(`https://example.test/#2.${id}.${key}`);
    expect(parseFragment(new URL(plain).hash)).toEqual({ id, key, format: 2, passphrase: false, file: false });
    const protectedLink = buildLink("https://example.test", { id, key, format: 2, passphrase: true, file: false });
    expect(protectedLink).toBe(`https://example.test/#2p.${id}.${key}`);
    expect(parseFragment(new URL(protectedLink).hash)).toEqual({ id, key, format: 2, passphrase: true, file: false });
  });

  it("builds and parses the two file forms, 2f and 2fp", () => {
    const plain = buildLink("https://example.test", { id, key, format: 2, passphrase: false, file: true });
    expect(plain).toBe(`https://example.test/#2f.${id}.${key}`);
    expect(parseFragment(new URL(plain).hash)).toEqual({ id, key, format: 2, passphrase: false, file: true });
    const protectedLink = buildLink("https://example.test", { id, key, format: 2, passphrase: true, file: true });
    expect(protectedLink).toBe(`https://example.test/#2fp.${id}.${key}`);
    expect(parseFragment(new URL(protectedLink).hash)).toEqual({ id, key, format: 2, passphrase: true, file: true });
  });

  it("never builds a file link in format 1", () => {
    expect(buildLink("https://example.test", { id, key, format: 1, passphrase: false, file: true })).toBe(`https://example.test/#${id}.${key}`);
  });

  it("never builds a passphrase link in format 1", () => {
    expect(buildLink("https://example.test", { id, key, format: 1, passphrase: true, file: false })).toBe(`https://example.test/#${id}.${key}`);
  });

  it("accepts the fragment without the leading #", () => {
    expect(parseFragment(`2p.${id}.${key}`)).toEqual({ id, key, format: 2, passphrase: true, file: false });
  });

  it("treats an empty fragment as no link", () => {
    expect(parseFragment("")).toBeNull();
    expect(parseFragment("#")).toBeNull();
  });

  it.each([
    `#${id}`,
    `#${id}.`,
    `#${id}.${key.slice(1)}`,
    `#${id.slice(1)}.${key}`,
    `#${id}.${key}.x`,
    `#${id}.${key}.2`,
    `#${id}.${key}.2p`,
    `#3.${id}.${key}`,
    `#1.${id}.${key}`,
    `#2P.${id}.${key}`,
    `#2pp.${id}.${key}`,
    `#2pf.${id}.${key}`,
    `#2F.${id}.${key}`,
    `#2FP.${id}.${key}`,
    `#f2.${id}.${key}`,
    `#2ff.${id}.${key}`,
    `#2fpp.${id}.${key}`,
    `#2f.${id}`,
    `#2f.${id}.${key}.x`,
    `#2f..${key}`,
    `#2f.${id}.${key.slice(1)}`,
    `#.${id}.${key}`,
    `#2.${id}.${key}.x`,
    `#2.${id}.${key.slice(1)}`,
    `#2p.${id}`,
    `#2.${id}.`,
    `#2.${id.slice(1)}.${key}`,
    `#${id}.${key}=`,
    "#hello",
  ])("flags a damaged fragment: %s", (hash) => {
    expect(parseFragment(hash)).toBe("invalid");
  });
});

describe("pickTtlOption", () => {
  const values = [3600, 86400, 604800];
  it("picks the largest option not above maxTtl", () => {
    expect(pickTtlOption(86400, values)).toBe(86400);
    expect(pickTtlOption(90000, values)).toBe(86400);
    expect(pickTtlOption(3600, values)).toBe(3600);
    expect(pickTtlOption(3600, [604800, 3600, 86400])).toBe(3600);
  });
  it("returns null when nothing fits", () => {
    expect(pickTtlOption(60, values)).toBeNull();
  });
});

describe("lowerTtlSelection", () => {
  const values = [3600, 86400, 604800];
  it("lowers a longer selection to the largest option that fits", () => {
    expect(lowerTtlSelection(604800, 86400, values)).toBe(86400);
    expect(lowerTtlSelection(604800, 90000, values)).toBe(86400);
    expect(lowerTtlSelection(86400, 3600, values)).toBe(3600);
  });
  it("never raises the selection: a shorter pick keeps the sender's choice", () => {
    expect(lowerTtlSelection(3600, 86400, values)).toBeNull();
    expect(lowerTtlSelection(3600, 604800, values)).toBeNull();
  });
  it("leaves an equal selection alone", () => {
    expect(lowerTtlSelection(86400, 86400, values)).toBeNull();
  });
  it("returns null when no option fits", () => {
    expect(lowerTtlSelection(3600, 60, values)).toBeNull();
  });
});

describe("ApiError.maxTtl", () => {
  afterEach(() => vi.unstubAllGlobals());
  async function failWith(body: unknown, status = 409): Promise<ApiError> {
    vi.stubGlobal("fetch", async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
    try {
      await createSecret(new Uint8Array(40), 604800, "text");
    } catch (e) {
      return e as ApiError;
    }
    throw new Error("should have failed");
  }
  it("reads a valid maxTtl", async () => {
    const e = await failWith({ error: "full", maxTtl: 86400 });
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(409);
    expect(e.maxTtl).toBe(86400);
  });
  it("ignores missing, string, fractional and out-of-range values and non-JSON", async () => {
    expect((await failWith({ error: "x" })).maxTtl).toBeUndefined();
    expect((await failWith({ error: "x", maxTtl: "86400" })).maxTtl).toBeUndefined();
    expect((await failWith({ error: "x", maxTtl: 1.5 })).maxTtl).toBeUndefined();
    expect((await failWith({ error: "x", maxTtl: 59 })).maxTtl).toBeUndefined();
    expect((await failWith({ error: "x", maxTtl: 604801 })).maxTtl).toBeUndefined();
    expect((await failWith("not json")).maxTtl).toBeUndefined();
  });
});

describe("interop: parsers before format 2 reject the new links before anything is revealed", () => {
  // The parsing rule of the code before format 2 (src/web/link.ts and the CLI's parseLinkInput), copied verbatim.
  function oldParseFragment(hash: string): { id: string; key: string } | "invalid" | null {
    const fragment = hash.replace(/^#/, "");
    if (fragment === "") return null;
    const [id, key, ...rest] = fragment.split(".");
    if (rest.length > 0 || !id || !key || !/^[A-Za-z0-9_-]{22}$/.test(id) || !/^[A-Za-z0-9_-]{43}$/.test(key)) return "invalid";
    return { id, key };
  }
  const id = "A".repeat(22);
  const key = "b".repeat(43);

  it("old readers call 2. and 2p. links invalid (nothing is burnt), and still read v1", () => {
    expect(oldParseFragment(`#2.${id}.${key}`)).toBe("invalid");
    expect(oldParseFragment(`#2p.${id}.${key}`)).toBe("invalid");
    expect(oldParseFragment(`#2f.${id}.${key}`)).toBe("invalid");
    expect(oldParseFragment(`#2fp.${id}.${key}`)).toBe("invalid");
    expect(oldParseFragment(`#${id}.${key}`)).toEqual({ id, key });
  });

  it("new readers read what old writers made, and old writers' links parse identically", () => {
    expect(parseFragment(`#${id}.${key}`)).toMatchObject({ id, key, format: 1, passphrase: false, file: false });
  });
});

describe("FORMAT_PATTERN", () => {
  it("matches exactly 2, 2p, 2f and 2fp", async () => {
    const { FORMAT_PATTERN } = await import("../src/shared/limits");
    for (const ok of ["2", "2p", "2f", "2fp"]) expect(FORMAT_PATTERN.test(ok)).toBe(true);
    for (const bad of ["", "1", "3", "2P", "2pp", "p2", " 2", "2\n", "2pf", "2F", "f2", "2ff", "2fpp", "2fp\n"]) {
      expect(FORMAT_PATTERN.test(bad)).toBe(false);
    }
  });

  it("the pattern of blob-v2 / CLI 0.2.0 (/^2p?$/) rejects 2f and 2fp, so those readers call the links damaged before any reveal", () => {
    const v2Pattern = /^2p?$/;
    expect(v2Pattern.test("2f")).toBe(false);
    expect(v2Pattern.test("2fp")).toBe(false);
    expect(v2Pattern.test("2p")).toBe(true);
  });
});

describe("short links (#s.<code>)", () => {
  const code = "k7mq-x2fp-9dtw";
  const words = "okay-episode-pen-uncle-resemble-total";
  const chars = { code, spelling: "chars" } as const;

  it("buildShortLink writes the canonical character spelling after #s.", () => {
    expect(buildShortLink("https://onetimepass.pages.dev", code)).toBe(`https://onetimepass.pages.dev/#s.${code}`);
    expect(buildShortLink("https://x.example", "k7mqx2fp9dtw")).toBe("https://x.example/#s.k7mq-x2fp-9dtw");
    expect(() => buildShortLink("https://x.example", "k7mq-x2fp")).toThrow();
  });

  it.each([
    ["with #", `#s.${code}`],
    ["without #", `s.${code}`],
    ["capital S", `#S.${code}`],
    ["upper case code", "#s.K7MQ-X2FP-9DTW"],
    ["no hyphens", "#s.k7mqx2fp9dtw"],
    ["underscores", "#s.k7mq_x2fp_9dtw"],
    ["percent-encoded hyphens and spaces", "#s.k7mq%2Dx2fp%209dtw"],
  ])("reads the character spelling: %s", async (_name, hash) => {
    expect(await parseShortFragment(hash)).toEqual(chars);
  });

  it("maps look-alike characters", async () => {
    expect(await parseShortFragment("#s.oooo-iiii-llll")).toEqual({ code: "0000-1111-1111", spelling: "chars" });
  });

  it.each([
    ["hyphens", `#s.${words}`],
    ["dots", "#s.okay.episode.pen.uncle.resemble.total"],
    ["percent-encoded spaces", "#s.okay%20episode%20pen%20uncle%20resemble%20total"],
    ["upper case", `#S.${words.toUpperCase()}`],
    ["prefix completion", "#s.okay-epis-pen-uncl-resem-total"],
  ])("reads the word spelling: %s", async (_name, hash) => {
    expect(await parseShortFragment(hash)).toEqual({ code, spelling: "words" });
  });

  it("returns null for fragments that are not short links", async () => {
    const id = "A".repeat(22);
    const key = "B".repeat(43);
    for (const hash of ["", "#", `#${id}.${key}`, `#2.${id}.${key}`, `#2fp.${id}.${key}`, "#s", "#sx.k7mq-x2fp-9dtw", "#k7mq-x2fp-9dtw", "#something"]) {
      expect(await parseShortFragment(hash), hash).toBeNull();
    }
  });

  it("returns invalid for a bad spelling after s.", async () => {
    for (const hash of [
      "#s.",
      "#s.k7mq-x2fp-9dt",
      "#s.k7mq-x2fp-9dtwz",
      "#s.k7mq-x2fp-9dtu",
      "#s.k7mq-x2fp-9dt%",
      "#s.%zz",
      "#s.okay-episode-pen-uncle-resemble",
      "#s.okay-episode-xyzzy-uncle-resemble-total",
      "#s.okay-episode-pen-uncle-resemble-woman", // all words known, check fails
      `#s.${"A".repeat(22)}.${"B".repeat(43)}`,
    ]) {
      expect(await parseShortFragment(hash), hash).toBe("invalid");
    }
  });

  it("leaves parseFragment unchanged: every short form is invalid there", () => {
    for (const hash of [`#s.${code}`, `s.${code}`, "#s.k7mqx2fp9dtw", `#s.${words}`, "#s.okay.episode.pen.uncle.resemble.total", "#S.k7mq-x2fp-9dtw"]) {
      expect(parseFragment(hash), hash).toBe("invalid");
    }
  });
});

describe("encryptSecret with a given link key (short links)", () => {
  const codec = createCodec({ writeFormat: 2, pbkdf2Iterations: 1000 });
  const linkKey = toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 1));

  it("uses the given key and the blob opens through the normal v2 path", async () => {
    const made = await codec.encryptSecret("short secret", undefined, { linkKey });
    expect(made).toMatchObject({ key: linkKey, format: 2, passphrase: false, file: false });
    expect(made.blob.length).toBe(286);
    expect(await codec.decryptSecret(made.blob, { key: linkKey, format: 2, passphrase: false, file: false })).toBe("short secret");
  });

  it("works with a passphrase", async () => {
    const made = await codec.encryptSecret("short secret", "correct horse", { linkKey });
    expect(made).toMatchObject({ key: linkKey, passphrase: true });
    expect(made.blob[1]).toBe(1);
    expect(await codec.decryptSecret(made.blob, { key: linkKey, format: 2, passphrase: true, file: false }, "correct horse")).toBe("short secret");
  });

  it("still draws a fresh IV every time", async () => {
    const a = await codec.encryptSecret("same", undefined, { linkKey });
    const b = await codec.encryptSecret("same", undefined, { linkKey });
    expect(Buffer.from(a.blob.subarray(2, 14)).equals(Buffer.from(b.blob.subarray(2, 14)))).toBe(false);
  });

  it("refuses a key that is not a valid link key", async () => {
    for (const bad of ["", "short", linkKey.slice(1), linkKey + "A", linkKey.slice(0, 42) + "=", linkKey.slice(0, 42) + "!"]) {
      await expect(codec.encryptSecret("x", undefined, { linkKey: bad }), bad).rejects.toThrow("Invalid key");
    }
    // 43 characters whose last character carries bits beyond the 256: two spellings of one key are not allowed.
    const last = linkKey.slice(-1);
    const other = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
      .split("")
      .find((c) => c !== last && fromBase64Url(linkKey.slice(0, 42) + c).every((b, i) => b === fromBase64Url(linkKey)[i]))!;
    await expect(codec.encryptSecret("x", undefined, { linkKey: linkKey.slice(0, 42) + other })).rejects.toThrow("Invalid key");
  });

  it("needs format 2", async () => {
    await expect(createCodec({ writeFormat: 1 }).encryptSecret("x", undefined, { linkKey })).rejects.toThrow();
  });

  it("without the option nothing changes: a random key", async () => {
    const a = await codec.encryptSecret("x");
    expect(a.key).not.toBe(linkKey);
    expect(KEY_PATTERN.test(a.key)).toBe(true);
  });
});

describe("createShortSecret (PUT /api/secrets/<id>)", () => {
  const id = "Zm9vYmFyYmF6cXV4MTIzNA".slice(0, 22);
  const blob = new Uint8Array(40).fill(5);

  function stub(response: Response | (() => Response)): { calls: Array<{ url: string; init: RequestInit }> } {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return typeof response === "function" ? response() : response;
    });
    return { calls };
  }
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  afterEach(() => vi.unstubAllGlobals());

  it("sends a PUT with If-None-Match: *, the octet-stream body, ttl and kind, and resolves on the echoed id", async () => {
    const { calls } = stub(reply(201, { id }));
    const controller = new AbortController();
    await expect(createShortSecret(id, blob, 86400, "text-pass", controller.signal)).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`/api/secrets/${id}?ttl=86400&kind=text-pass`);
    expect(calls[0]!.init.method).toBe("PUT");
    expect(calls[0]!.init.headers).toEqual({ "Content-Type": "application/octet-stream", "If-None-Match": "*" });
    expect(calls[0]!.init.body).toBe(blob);
    expect(calls[0]!.init.signal).toBe(controller.signal);
  });

  it("refuses an answer that echoes another id", async () => {
    stub(reply(201, { id: "A".repeat(22) }));
    await expect(createShortSecret(id, blob, 3600, "text")).rejects.toThrow(/different/i);
    stub(reply(201, {}));
    await expect(createShortSecret(id, blob, 3600, "text")).rejects.toThrow();
    stub(new Response("not json", { status: 201 }));
    await expect(createShortSecret(id, blob, 3600, "text")).rejects.toThrow();
  });

  it("throws an ApiError with status 412 when the code is taken", async () => {
    stub(reply(412, { error: "This code is taken" }));
    const e = (await createShortSecret(id, blob, 3600, "text").catch((x: unknown) => x)) as ApiError;
    expect(e).toBeInstanceOf(ApiError);
    expect([e.status, e.message]).toEqual([412, "This code is taken"]);
  });

  it("carries maxTtl from a 409", async () => {
    stub(reply(409, { error: "Short links can last at most 1 day.", maxTtl: 86400 }));
    const e = (await createShortSecret(id, blob, 172800, "text").catch((x: unknown) => x)) as ApiError;
    expect([e.status, e.maxTtl]).toEqual([409, 86400]);
  });

  it("throws an ApiError with status 405 for a server without PUT, and for 503", async () => {
    stub(reply(405, { error: "Method not allowed" }));
    expect(((await createShortSecret(id, blob, 3600, "text").catch((x: unknown) => x)) as ApiError).status).toBe(405);
    stub(reply(503, { error: "The service is full right now, try again later" }));
    expect(((await createShortSecret(id, blob, 3600, "text").catch((x: unknown) => x)) as ApiError).status).toBe(503);
  });

  it("does not send anything for an id that is not an id", async () => {
    const { calls } = stub(reply(201, { id }));
    await expect(createShortSecret("short", blob, 3600, "text")).rejects.toThrow();
    await expect(createShortSecret(`${id.slice(0, 21)}/`, blob, 3600, "text")).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it("passes a network failure through", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("network down");
    });
    await expect(createShortSecret(id, blob, 3600, "text")).rejects.toThrow("network down");
  });
});
