import { createCipheriv, hkdfSync, pbkdf2Sync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toBase64Url } from "../../src/web/base64url";
import { createCodec } from "../../src/web/crypto";
import { codeBytes, deriveFromCode } from "../../src/web/short-code";

// ---- An independent implementation of docs/plans/short-links.md decision 3, node:crypto only. ----
const hkdf = (ikm: Uint8Array, info: string, bytes: number): Buffer =>
  Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), Buffer.from(info, "ascii"), bytes));

function refDerive(code: string, iterations: number) {
  const s = pbkdf2Sync(Buffer.from(codeBytes(code)), Buffer.from("onetime short v1", "ascii"), iterations, 32, "sha256");
  return {
    s: s.toString("hex"),
    id: toBase64Url(hkdf(s, "onetime short v1 id", 16)),
    idPassphrase: toBase64Url(hkdf(s, "onetime short v1 id passphrase", 16)),
    key: toBase64Url(hkdf(s, "onetime short v1 key", 32)),
  };
}

// Computed on 2026-12-15 from the specification (the plan's "Test vectors" table); hard-coded so the reference above is checked too.
const VECTORS = [
  { code: "0000-0000-0000", s: /^e3aa8d93.*e897$/, id: "3okJjECRGGhRG9MdTXWPAA", idPassphrase: "sJavO0TqA-4I1ld0OmBVnw", key: "X2gEVN9D7vOKjp83QXfnCxOQqby46qsCSZehU4iW-eY" },
  { code: "zzzz-zzzz-zzzz", s: /^a30fd7ba.*e41c$/, id: "5Iv7ZE3RT0NLeA5jN5289g", idPassphrase: "ITJwSiKGKkI3WaUNx2pAqg", key: "lLUcGKA4di_dyJMYg9yWQR256tY-kqese9HHTg-zAH8" },
  { code: "k7mq-x2fp-9dtw", s: /^59b8a1c5.*4a04$/, id: "vfN1-6bQHXNzWo0xonkMjQ", idPassphrase: "rCIuvyVtH2LaHPDDFahk-Q", key: "RdgVEvMsHbnvjxBz600iIdqgvS7iRlXlWDZxQVG73UQ" },
];

describe("short-code key derivation (600,000 iterations)", () => {
  for (const v of VECTORS) {
    it(`the reference reproduces the plan's vector for ${v.code}`, () => {
      const ref = refDerive(v.code, 600_000);
      expect(ref.s).toMatch(v.s);
      expect({ id: ref.id, idPassphrase: ref.idPassphrase, key: ref.key }).toEqual({ id: v.id, idPassphrase: v.idPassphrase, key: v.key });
    });

    it(`deriveFromCode gives the same for ${v.code}`, async () => {
      expect(await deriveFromCode(v.code)).toEqual({ id: v.id, idPassphrase: v.idPassphrase, key: v.key });
    });
  }

  it("ids and key are valid for the existing patterns and different from each other", async () => {
    const { id, idPassphrase, key } = await deriveFromCode("k7mq-x2fp-9dtw");
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(idPassphrase).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Set([id, idPassphrase, key]).size).toBe(3);
  });

  it("reads the code without hyphens too, and rejects anything else", async () => {
    expect(await deriveFromCode("k7mqx2fp9dtw")).toEqual(await deriveFromCode("k7mq-x2fp-9dtw"));
    await expect(deriveFromCode("k7mq-x2fp-9dt")).rejects.toThrow();
    await expect(deriveFromCode("K7MQ-X2FP-9DTW")).rejects.toThrow();
  });

  it("honours the iteration hook and matches the reference at another count", async () => {
    const ref = refDerive("k7mq-x2fp-9dtw", 1000);
    expect(await deriveFromCode("k7mq-x2fp-9dtw", { pbkdf2Iterations: 1000 })).toEqual({ id: ref.id, idPassphrase: ref.idPassphrase, key: ref.key });
    expect(ref.id).not.toBe(VECTORS[2]!.id);
  });

  it("refuses a nonsense iteration count", async () => {
    await expect(deriveFromCode("k7mq-x2fp-9dtw", { pbkdf2Iterations: 0 })).rejects.toThrow();
    await expect(deriveFromCode("k7mq-x2fp-9dtw", { pbkdf2Iterations: 1.5 })).rejects.toThrow();
  });
});

describe("the derived key opens an ordinary v2 blob", () => {
  // Fixed IV and plaintext under K_link of the plan's third vector, built by hand: header [2, 0] as AAD, block of 256 bytes.
  it("a blob made by the reference with K_link opens through the unchanged v2 codec", async () => {
    const kLink = Buffer.from(VECTORS[2]!.key, "base64url");
    const key = hkdf(kLink, "onetime v2 key", 32);
    const inner = Buffer.alloc(256);
    inner.writeUInt32BE(14, 0);
    inner.write("short link ok!", 4, "utf8");
    const iv = Buffer.alloc(12, 7);
    const header = Buffer.from([2, 0]);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(header);
    const body = Buffer.concat([cipher.update(inner), cipher.final()]);
    const blob = new Uint8Array(Buffer.concat([header, iv, body, cipher.getAuthTag()]));
    expect(blob.length).toBe(286);
    const codec = createCodec();
    expect(await codec.decryptSecret(blob, { key: VECTORS[2]!.key, format: 2, passphrase: false, file: false })).toBe("short link ok!");
  });
});
