import { describe, expect, it } from "vitest";
import { deriveFromCode } from "../src/web/short-code";

// Values computed with node:crypto (test/node/short-kdf.test.ts holds the independent implementation) at 1,000 iterations,
// because workerd refuses high PBKDF2 counts; the hook is the same one the codec has.
describe("deriveFromCode in the Workers runtime", () => {
  it("reproduces the reference at 1,000 iterations", async () => {
    expect(await deriveFromCode("k7mq-x2fp-9dtw", { pbkdf2Iterations: 1000 })).toEqual({
      id: "UdeLytRPtQDCaiXQHRsOGg",
      idPassphrase: "BcQGfX295qCFHjZYUQt0kA",
      key: "hIzey1KQsuesa_I-efY3fYrG6tIKpTpWxWHTC0HUmzA",
    });
  });
});
