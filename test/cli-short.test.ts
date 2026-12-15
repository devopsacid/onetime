import { describe, expect, it } from "vitest";
import { EXIT, parseArgs, run, UsageError } from "../cli/core";
import { toWords } from "../src/web/code-words";
import { deriveFromCode } from "../src/web/short-code";
import type { Usage } from "../src/worker/usage";
import { makeIo, routerFetch, SERVER, type Recorded } from "./cli-helpers";

const PASS = "correct horse battery";
// makeIo already sets pbkdf2Iterations: 1000 (workerd refuses the real count); the core hands it to the code KDF too.
const ITER = {};

function setup(extra: Parameters<typeof makeIo>[0] = {}, usage?: Usage) {
  const rec: Recorded = { urls: [], methods: [] };
  return { rec, opts: { fetch: routerFetch(rec, usage), env: { ONETIME_SERVER: SERVER }, ...extra } };
}

async function send(secret: string, args: string[] = [], extra: Parameters<typeof makeIo>[0] = {}) {
  const { rec, opts } = setup({ stdin: secret, ...extra });
  const io = makeIo(opts);
  const code = await run(["send", ...args], io);
  return { io, code, rec };
}

async function get(input: string, args: string[] = [], extra: Parameters<typeof makeIo>[0] = {}) {
  const { rec, opts } = setup({ stdin: input, ...extra });
  const io = makeIo(opts);
  const code = await run(["get", "-", ...args], io);
  return { io, code, rec };
}

const codeOf = (link: string) => link.trim().replace(`${SERVER}/#s.`, "");

describe("parseArgs for short links", () => {
  it("accepts --short and --words (which implies --short) on send and gen", () => {
    expect(parseArgs(["send", "--short"])).toMatchObject({ kind: "send", short: "chars" });
    expect(parseArgs(["send", "--words"])).toMatchObject({ kind: "send", short: "words" });
    expect(parseArgs(["send", "--short", "--words"])).toMatchObject({ short: "words" });
    expect(parseArgs(["gen", "--short"])).toMatchObject({ kind: "gen", short: "chars" });
    expect(parseArgs(["gen", "--words"])).toMatchObject({ kind: "gen", short: "words" });
    expect(parseArgs(["send"])).not.toHaveProperty("short");
  });
  it("refuses --short with --file, with --print-only and with a ttl above 1 day", () => {
    expect(() => parseArgs(["send", "--short", "--file", "x"])).toThrow("Short links are for text only.");
    expect(() => parseArgs(["send", "--words", "--file", "x"])).toThrow(UsageError);
    expect(() => parseArgs(["gen", "--short", "--print-only"])).toThrow(UsageError);
    for (const ttl of ["7d", "86401", "604800"]) {
      expect(() => parseArgs(["send", "--short", "--ttl", ttl]), ttl).toThrow(/at most 1d/);
      expect(() => parseArgs(["gen", "--words", "--ttl", ttl]), ttl).toThrow(/at most 1d/);
    }
    expect(parseArgs(["send", "--short", "--ttl", "1h"])).toMatchObject({ ttl: 3600, short: "chars" });
    expect(parseArgs(["send", "--short", "--ttl", "1d"])).toMatchObject({ ttl: 86400 });
  });
  it("joins several words given as separate arguments for get and status, but not links", () => {
    expect(parseArgs(["get", "okay", "episode", "pen", "uncle", "resemble", "total"])).toMatchObject({ kind: "get", link: "okay episode pen uncle resemble total" });
    expect(parseArgs(["status", "okay", "episode", "pen"])).toMatchObject({ kind: "status", link: "okay episode pen" });
    expect(() => parseArgs(["get", "https://a.example/#s.k7mq", "okay"])).toThrow(/takes one link/);
    expect(() => parseArgs(["get", "a", "b#c"])).toThrow(/takes one link/);
  });
});

describe("send --short and gen --short", () => {
  it("prints only the link on stdout, never the code on stderr, and the secret opens through get with the link", async () => {
    const { io, code, rec } = await send("hunter2 secret", ["--short"], ITER);
    expect(code, io.err).toBe(EXIT.ok);
    expect(io.out).toMatch(new RegExp(`^${SERVER}/#s\\.[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}-[0-9a-hjkmnp-tv-z]{4}\\n$`));
    const secretCode = codeOf(io.out);
    expect(io.err).not.toContain(secretCode);
    expect(io.err).not.toContain(secretCode.replaceAll("-", ""));
    expect(io.err).toMatch(/weaker/i);
    expect(io.err).toMatch(/at most 1 day/i);
    expect(io.err).toMatch(/home page/i);
    expect(rec.methods).toEqual(["PUT"]);
    expect(rec.urls[0]).toMatch(/\/api\/secrets\/[A-Za-z0-9_-]{22}\?ttl=86400&kind=text$/);

    const opened = await get(io.out.trim());
    expect(opened.code, opened.io.err).toBe(EXIT.ok);
    expect(opened.io.out).toBe("hunter2 secret");
    expect(opened.rec.methods).toEqual(["GET", "GET", "POST"]);
    const again = await get(io.out.trim());
    expect(again.code).toBe(EXIT.gone);
    expect(again.io.err).toMatch(/No secret matches this code/);
  });

  it("the server sees the derived id, never the code; PUT carries If-None-Match: *", async () => {
    const seen: Array<{ method: string; url: string; inm: string | null; body: string }> = [];
    const real = routerFetch();
    const spy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      seen.push({ method: request.method, url: request.url, inm: request.headers.get("If-None-Match"), body: "" });
      return real(input, init);
    }) as typeof fetch;
    const io = makeIo({ stdin: "s", fetch: spy, env: { ONETIME_SERVER: SERVER }, ...ITER });
    expect(await run(["send", "--short"], io)).toBe(EXIT.ok);
    const secretCode = codeOf(io.out);
    const derived = await deriveFromCode(secretCode, { pbkdf2Iterations: 1000 });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("PUT");
    expect(seen[0]!.inm).toBe("*");
    expect(seen[0]!.url).toContain(`/api/secrets/${derived.id}?`);
    for (const s of seen) {
      expect(s.url).not.toContain(secretCode);
      expect(s.url).not.toContain(derived.key);
    }
  });

  it("--words prints the 6-word spelling in the link and it opens, also as separate arguments", async () => {
    const { io, code } = await send("word secret", ["--words"], ITER);
    expect(code, io.err).toBe(EXIT.ok);
    const spelling = codeOf(io.out);
    expect(spelling.split("-")).toHaveLength(6);
    expect(io.err).not.toContain(spelling);
    const opened = await get(io.out.trim());
    expect(opened.io.out).toBe("word secret");
  });

  it("opens by a bare code, s.<code>, #s.<code> and a link without https://", async () => {
    for (const make of [(c: string) => c, (c: string) => `s.${c}`, (c: string) => `#s.${c}`, (c: string) => `onetime.test/#s.${c}`, (c: string) => `S.${c.toUpperCase()}`]) {
      const sent = await send("form", ["--short"], ITER);
      const opened = await get(make(codeOf(sent.io.out)));
      expect(opened.code, `${make("X")}: ${opened.io.err}`).toBe(EXIT.ok);
      expect(opened.io.out).toBe("form");
    }
  });

  it("opens by words typed as separate arguments or at the prompt", async () => {
    const sent = await send("spoken", ["--words"], ITER);
    const words = codeOf(sent.io.out).split("-");
    const { opts } = setup({ stdin: null, prompt: words.join(" "), ...ITER });
    const io = makeIo(opts);
    expect(await run(["get"], io)).toBe(EXIT.ok);
    expect(io.out).toBe("spoken");
    expect(io.prompts).toEqual(["Link or code (input hidden): "]);
    const sent2 = await send("joined", ["--words"], ITER);
    const io2 = makeIo(setup({ ...ITER }).opts);
    expect(await run(["get", ...codeOf(sent2.io.out).split("-")], io2), io2.err).toBe(EXIT.ok);
    expect(io2.out).toBe("joined");
    expect(io2.err).toMatch(/shell history/);
  });

  it("works with a passphrase: found by the second lookup, wrong passphrase burns, no passphrase is asked for when the code is wrong", async () => {
    const files = { "/p": PASS, "/bad": "wrong wrong wrong" };
    const sent = await send("protected", ["--short", "--passphrase-file", "/p"], { ...ITER, files });
    expect(sent.code, sent.io.err).toBe(EXIT.ok);
    expect(sent.io.err).toMatch(/passphrase separately/i);
    const link = sent.io.out.trim();

    // No passphrase available: usage error, nothing burned.
    const refused = await get(link, [], ITER);
    expect(refused.code).toBe(EXIT.usage);
    expect(refused.rec.methods).toEqual(["GET", "GET"]);
    const status = makeIo(setup({ stdin: link, ...ITER }).opts);
    expect(await run(["status", "-"], status)).toBe(EXIT.ok);
    expect(status.err).toMatch(/needs a passphrase/);

    const ok = await get(link, ["--passphrase-file", "/p"], { ...ITER, files });
    expect(ok.code, ok.io.err).toBe(EXIT.ok);
    expect(ok.io.out).toBe("protected");

    const sent2 = await send("protected", ["--short", "--passphrase-file", "/p"], { ...ITER, files });
    const wrong = await get(sent2.io.out.trim(), ["--passphrase-file", "/bad"], { ...ITER, files });
    expect(wrong.code).toBe(EXIT.decrypt);
    expect((await get(sent2.io.out.trim(), ["--passphrase-file", "/p"], { ...ITER, files })).code).toBe(EXIT.gone);
  });

  it("refuses a passphrase file on a code without one, without burning", async () => {
    const sent = await send("plain", ["--short"], ITER);
    const files = { "/p": PASS };
    expect((await get(sent.io.out.trim(), ["--passphrase-file", "/p"], { ...ITER, files })).code).toBe(EXIT.usage);
    expect((await get(sent.io.out.trim(), [], ITER)).io.out).toBe("plain");
  });

  it("status says waiting without using it up, then gone", async () => {
    const sent = await send("peek", ["--short"], ITER);
    const status = makeIo(setup({ stdin: sent.io.out, ...ITER }).opts);
    expect(await run(["status", "-"], status)).toBe(EXIT.ok);
    expect(status.err).toMatch(/still waiting/);
    expect((await get(sent.io.out.trim())).io.out).toBe("peek");
    const after = makeIo(setup({ stdin: sent.io.out, ...ITER }).opts);
    expect(await run(["status", "-"], after)).toBe(EXIT.gone);
    expect(after.err).toMatch(/No secret matches this code/);
  });

  it("gen --short makes a link that opens and does not print the secret", async () => {
    const { opts } = setup({ ...ITER });
    const io = makeIo(opts);
    expect(await run(["gen", "--short", "--type", "hex"], io), io.err).toBe(EXIT.ok);
    expect(io.out).toMatch(/^https:\/\/onetime\.test\/#s\./);
    const opened = await get(io.out.trim());
    expect(opened.io.out).toMatch(/^[0-9a-f]{64}$/);
  });

  it("counts create and reveal as text / text-pass, nothing else", async () => {
    const calls: Array<[string, string]> = [];
    const usage = { count: (event: string, label: string) => void calls.push([event, label]) } as Usage;
    const rec: Recorded = { urls: [], methods: [] };
    const io = makeIo({ stdin: "u", fetch: routerFetch(rec, usage), env: { ONETIME_SERVER: SERVER }, ...ITER });
    await run(["send", "--short"], io);
    const io2 = makeIo({ stdin: io.out, fetch: routerFetch(rec, usage), env: { ONETIME_SERVER: SERVER }, ...ITER });
    await run(["get", "-"], io2);
    expect(calls).toEqual([["create", "text"], ["reveal", "text"]]);
  });
});

describe("local errors send nothing", () => {
  const cases: Array<[string, string, number, RegExp]> = [
    ["an unknown word", "okay episode xyzzy uncle resemble total", EXIT.badLink, /Word 3 is not in the word list\./],
    ["a retired word", "gun episode pen uncle resemble total", EXIT.badLink, /Word 1 is not in the word list\./],
    ["words that do not fit together", "okay episode pen uncle resemble woman", EXIT.badLink, /do not fit together/],
    ["too few words", "okay episode pen uncle resemble", EXIT.badLink, /6 words|damaged/],
    ["a character that is not in a code", "s.k7mq-x2fp-9dtu", EXIT.badLink, /character that cannot be in a code/],
    ["a code of the wrong length", "s.k7mq-x2fp-9dt", EXIT.badLink, /12 characters/],
  ];
  for (const [name, input, exit, message] of cases) {
    it(`${name}: exit ${exit}, no request, nothing echoed`, async () => {
      const io = makeIo({ stdin: input, env: { ONETIME_SERVER: SERVER }, ...ITER });
      expect(await run(["get", "-"], io)).toBe(exit);
      expect(io.err).toMatch(message);
      expect(io.err).not.toContain("k7mq");
    });
  }
  it("--short with --file and --ttl 7d fail before anything is read or sent", async () => {
    const io = makeIo({ stdin: null, env: { ONETIME_SERVER: SERVER }, promptQueue: [], ...ITER });
    expect(await run(["send", "--short", "--file", "x"], io)).toBe(EXIT.usage);
    expect(await run(["send", "--short", "--ttl", "7d"], io)).toBe(EXIT.usage);
    expect(io.prompts).toEqual([]);
  });
});

describe("a typo, and servers that cannot do it", () => {
  it("a mistyped code finds nothing, burns nothing and the real code still works", async () => {
    const sent = await send("keep me", ["--short"], ITER);
    const real = codeOf(sent.io.out);
    const typo = `${real.slice(0, -1)}${real.endsWith("0") ? "1" : "0"}`;
    const wrong = await get(`s.${typo}`);
    expect(wrong.code).toBe(EXIT.gone);
    expect(wrong.io.err).toMatch(/No secret matches this code\. Check it for typos/);
    expect(wrong.rec.methods).toEqual(["GET", "GET"]);
    expect((await get(`s.${real}`)).io.out).toBe("keep me");
  });

  it("a server that answers 405 to PUT: exit 5 with a plain message", async () => {
    const fetch405 = (async () => Response.json({ error: "Method not allowed" }, { status: 405 })) as unknown as typeof fetch;
    const io = makeIo({ stdin: "x", fetch: fetch405, env: { ONETIME_SERVER: SERVER }, ...ITER });
    expect(await run(["send", "--short"], io)).toBe(EXIT.network);
    expect(io.err).toMatch(/does not offer short links yet/);
    expect(io.out).toBe("");
  });

  it("retries once with a new code when the code is taken, and gives up after a second 412", async () => {
    const real = routerFetch();
    const urls: string[] = [];
    let refuse = 1;
    const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (request.method === "PUT") {
        urls.push(request.url);
        if (refuse-- > 0) return Response.json({ error: "This code is taken" }, { status: 412 });
      }
      return real(input, init);
    }) as typeof fetch;
    const io = makeIo({ stdin: "again", fetch: flaky, env: { ONETIME_SERVER: SERVER }, ...ITER });
    expect(await run(["send", "--short"], io), io.err).toBe(EXIT.ok);
    expect(urls).toHaveLength(2);
    expect(urls[0]).not.toBe(urls[1]);
    expect((await get(io.out.trim())).io.out).toBe("again");

    const always = (async () => Response.json({ error: "This code is taken" }, { status: 412 })) as unknown as typeof fetch;
    const io2 = makeIo({ stdin: "x", fetch: always, env: { ONETIME_SERVER: SERVER }, ...ITER });
    expect(await run(["send", "--short"], io2)).toBe(EXIT.network);
    expect(io2.out).toBe("");
  });
});

describe("help", () => {
  it("documents --short, --words and codes", async () => {
    for (const args of [["--help"], ["send", "--help"], ["gen", "--help"], ["get", "--help"]]) {
      const io = makeIo({ ...ITER });
      expect(await run(args, io)).toBe(EXIT.ok);
      if (args[0] === "--help") {
        expect(io.out).toMatch(/--short/);
        expect(io.out).toMatch(/CODE/);
      } else if (args[0] === "get") {
        expect(io.out).toMatch(/code/i);
        expect(io.out).toMatch(/#s\./);
      } else {
        expect(io.out).toMatch(/--short/);
        expect(io.out).toMatch(/--words/);
      }
    }
  });
  it("derives words the same way as the library", async () => {
    expect((await toWords("k7mq-x2fp-9dtw")).length).toBe(6);
  });
});
