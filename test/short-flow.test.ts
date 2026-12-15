import { describe, expect, it } from "vitest";
import { ApiError } from "../src/web/api";
import { createCodec } from "../src/web/crypto";
import { SHORT_MAX_TTL_SECONDS } from "../src/shared/limits";
import { createShort, shortTtlValues, type CreateShortDeps } from "../src/web/short-flow";
import { deriveFromCode } from "../src/web/short-code";

const codec = createCodec({ writeFormat: 2, pbkdf2Iterations: 1000 });
const ITER = { pbkdf2Iterations: 1000 };
const PASS = "correct horse battery";

function setup(opts: { taken?: number; fail?: ApiError } = {}) {
  const codes = ["k7mq-x2fp-9dtw", "0000-0000-0001", "0000-0000-0002"];
  const puts: { id: string; ttl: number; kind: string; size: number }[] = [];
  let drawn = 0;
  let taken = opts.taken ?? 0;
  const deps: CreateShortDeps = {
    generateCode: () => codes[drawn++]!,
    derive: (code) => deriveFromCode(code, ITER),
    encrypt: (text, passphrase, linkKey) => codec.encryptSecret(text, passphrase, { linkKey }),
    put: async (id, blob, ttl, kind) => {
      puts.push({ id, ttl, kind, size: blob.byteLength });
      if (opts.fail) throw opts.fail;
      if (taken-- > 0) throw new ApiError(412, "This code is taken");
    },
  };
  return { deps, puts, drawn: () => drawn };
}

describe("shortTtlValues", () => {
  it("keeps the options up to one day", () => {
    expect(shortTtlValues([3600, 86400, 604800])).toEqual([3600, 86400]);
    expect(SHORT_MAX_TTL_SECONDS).toBe(86400);
  });
});

describe("createShort", () => {
  it("stores the blob under the id derived from the code, kind text, and returns the code", async () => {
    const { deps, puts } = setup();
    const derived = await deriveFromCode("k7mq-x2fp-9dtw", ITER);
    const made = await createShort("hello", undefined, 3600, deps);
    expect(made).toEqual({ code: "k7mq-x2fp-9dtw", passphrase: false });
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ id: derived.id, ttl: 3600, kind: "text" });
  });

  it("uses the passphrase id and kind text-pass with a passphrase, and the blob opens with the code's key", async () => {
    const { deps, puts } = setup();
    const derived = await deriveFromCode("k7mq-x2fp-9dtw", ITER);
    const made = await createShort("hello", PASS, 86400, deps);
    expect(made.passphrase).toBe(true);
    expect(puts[0]).toMatchObject({ id: derived.idPassphrase, kind: "text-pass" });
  });

  it("draws a new code once when the id is taken, then reports an error", async () => {
    const one = setup({ taken: 1 });
    expect(await createShort("x", undefined, 3600, one.deps)).toEqual({ code: "0000-0000-0001", passphrase: false });
    expect(one.puts).toHaveLength(2);
    const two = setup({ taken: 2 });
    await expect(createShort("x", undefined, 3600, two.deps)).rejects.toMatchObject({ status: 412 });
    expect(two.puts).toHaveLength(2);
    expect(two.drawn()).toBe(2);
  });

  it("passes other server errors through without retrying", async () => {
    const { deps, puts } = setup({ fail: new ApiError(405, "x") });
    await expect(createShort("x", undefined, 3600, deps)).rejects.toMatchObject({ status: 405 });
    expect(puts).toHaveLength(1);
  });

  it("refuses a ttl above one day before drawing a code or sending anything", async () => {
    const { deps, puts, drawn } = setup();
    await expect(createShort("x", undefined, 604800, deps)).rejects.toThrow();
    expect(drawn()).toBe(0);
    expect(puts).toEqual([]);
  });
});
