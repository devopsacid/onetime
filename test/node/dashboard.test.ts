import { generateKeyPairSync, createVerify, createPublicKey } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, chmodSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import {
  parseArgs, cfWindows, fetchFunctions, fetchD1, fetchAnalyticsEngine, fetchCloudflare, readKeyFile, makeJwt, fetchGa, derive, collect, introspect, DashboardError, QUOTAS,
} from "../../tools/dashboard-core.mjs";
import { StatsError, MAX_REPLY_BYTES } from "../../tools/stats-core.mjs";
import { ROOT } from "./helpers";
import * as F from "./dashboard.fixtures";

const { ACCOUNT, TOKEN, NOW } = F;
const cfEnv = { ONETIME_STATS_ACCOUNT_ID: ACCOUNT, ONETIME_STATS_TOKEN: TOKEN };
const json = (text: string, init: ResponseInit = {}) => new Response(text, { status: 200, ...init });
type Call = { url: string; body: string; headers: Record<string, string> };

/** A fake fetch: `routes` picks a reply by URL and body; every call is recorded. */
function fake(route: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), body: typeof init?.body === "string" ? init.body : "", headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)) };
    calls.push(call);
    return route(call);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const dir = mkdtempSync(join(tmpdir(), "dash-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const keyJson = (extra: Record<string, unknown> = {}) => JSON.stringify({ type: "service_account", client_email: F.FAKE_KEY_EMAIL, private_key: PEM, token_uri: "https://evil.example/token", ...extra });
function keyFile(name: string, mode: number, content = keyJson()) {
  const path = join(dir, name);
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

describe("parseArgs", () => {
  it("defaults to 14 days and takes --days and --out and --introspect", () => {
    expect(parseArgs([])).toEqual({ days: 14, out: null, introspect: false });
    expect(parseArgs(["--days", "30", "--out", "x.json"])).toEqual({ days: 30, out: "x.json", introspect: false });
    expect(parseArgs(["--days=3", "--introspect"]).introspect).toBe(true);
  });
  it.each([["0"], ["93"], ["x"], ["1.5"]])("refuses --days %s", (n) => {
    expect(() => parseArgs(["--days", n])).toThrow(StatsError);
  });
  it("refuses token-like arguments without echoing them", () => {
    for (const argv of [["--token", "x"], ["--key=abc"], ["--property", "1"], ["a".repeat(40)], ["--days", "b".repeat(60)]]) {
      let message = "";
      try {
        parseArgs(argv);
      } catch (error) {
        expect((error as StatsError).code).toBe(2);
        message = (error as Error).message;
      }
      expect(message).toMatch(/environment/);
      for (const part of argv) if (part.length > 3 && !part.startsWith("--")) expect(message).not.toContain(part);
    }
  });
  it("refuses anything else and a missing value", () => {
    expect(() => parseArgs(["--format", "x"])).toThrow(StatsError);
    expect(() => parseArgs(["--out"])).toThrow(StatsError);
  });
});

describe("cfWindows", () => {
  it("covers start of the first day to now in windows of at most 7 days", () => {
    const w = cfWindows(14, NOW);
    expect(w[0]!.start).toBe("2026-11-26T00:00:00.000Z");
    expect(w.at(-1)!.end).toBe(NOW.toISOString());
    for (const x of w) expect(Date.parse(x.end) - Date.parse(x.start)).toBeLessThanOrEqual(7 * 86_400_000);
    expect(w.length).toBe(3);
    for (let i = 1; i < w.length; i++) expect(w[i]!.start).toBe(w[i - 1]!.end);
  });
});

describe("fetchFunctions", () => {
  const rows = [F.fnRow("2026-12-09T10:00:00Z", "success", 90, 0, 1000, 5000), F.fnRow("2026-12-09T11:00:00Z", "success", 10, 0, 2000, 8000), F.fnRow("2026-12-09T11:00:00Z", "exceededResources", 2, 2, 3000, 40000)];
  it("sums per UTC day, weights p50 by requests, takes the largest p99, splits statuses and sends only the bearer header", async () => {
    const { fn, calls } = fake(() => json(F.functionsReply(rows)));
    const s = await fetchFunctions({ env: cfEnv, days: 1, fetch: fn, now: NOW });
    expect(s.available).toBe(true);
    expect(s.dataset).toBe("pagesFunctionsInvocationsAdaptiveGroups");
    const d = s.days.find((x: { day: string }) => x.day === "2026-12-09");
    expect(d).toMatchObject({ requests: 102, errors: 2, subrequests: 204, cpuP99Us: 40000, statuses: { success: 100, exceededResources: 2 } });
    expect(d.cpuP50Us).toBeCloseTo((90 * 1000 + 10 * 2000 + 2 * 3000) / 102, 5);
    expect(s.days.map((x: { day: string }) => x.day)).toEqual(["2026-12-09", "2026-12-10"]);
    expect(calls[0]!.url).toBe("https://api.cloudflare.com/client/v4/graphql");
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]!.body).toContain(ACCOUNT);
    expect(calls[0]!.body).not.toContain(TOKEN);
  });
  it("falls back to workersInvocationsAdaptive and keeps only pages-worker scripts", async () => {
    const { fn } = fake(({ body }) =>
      body.includes("pagesFunctionsInvocationsAdaptiveGroups")
        ? json(F.gqlError("unknown field pagesFunctionsInvocationsAdaptiveGroups"))
        : json(F.workersReply([F.fnRow("2026-12-10T01:00:00Z", "success", 7, 0, 100, 200, "pages-worker--123-production"), F.fnRow("2026-12-10T01:00:00Z", "success", 500, 0, 100, 200, "other-worker")])),
    );
    const s = await fetchFunctions({ env: cfEnv, days: 1, fetch: fn, now: NOW });
    expect(s.available).toBe(true);
    expect(s.dataset).toBe("workersInvocationsAdaptive");
    expect(s.days.find((x: { day: string }) => x.day === "2026-12-10").requests).toBe(7);
  });
  it("is unavailable, with a safe reason, when both datasets fail", async () => {
    const { fn } = fake(() => json(F.gqlError(`not authorized for ${TOKEN} \u0000 <script>`)));
    const s = await fetchFunctions({ env: cfEnv, days: 1, fetch: fn, now: NOW });
    expect(s.available).toBe(false);
    expect(JSON.stringify(s)).not.toContain(TOKEN);
    expect(s.reason).not.toMatch(/[<>\u0000]/);
    expect(s.reason.length).toBeLessThan(300);
  });
  it("reports HTTP errors without the body, an oversized reply, and non-JSON", async () => {
    for (const make of [
      () => new Response("secret body " + TOKEN, { status: 403 }),
      () => new Response("x".repeat(MAX_REPLY_BYTES + 10), { status: 200 }),
      () => json("<html>"),
    ]) {
      const { fn } = fake(() => make());
      const s = await fetchFunctions({ env: cfEnv, days: 1, fetch: fn, now: NOW });
      expect(s.available).toBe(false);
      expect(JSON.stringify(s)).not.toMatch(/secret body|tok_/);
    }
  });
  it("is unavailable without env and makes no request", async () => {
    const { fn, calls } = fake(() => json("{}"));
    for (const env of [{}, { ONETIME_STATS_ACCOUNT_ID: ACCOUNT }, { ONETIME_STATS_ACCOUNT_ID: "nothex", ONETIME_STATS_TOKEN: TOKEN }]) {
      const s = await fetchFunctions({ env, days: 1, fetch: fn, now: NOW });
      expect(s.available).toBe(false);
    }
    expect(calls.length).toBe(0);
  });
  it("drops malformed rows and survives a network failure", async () => {
    const bad = [{ sum: { requests: -1, errors: 0, subrequests: 0 }, quantiles: {}, dimensions: { datetime: "2026-12-10T00:00:00Z", status: "success" } }, null, { dimensions: {} }, F.fnRow("garbage", "success", 5, 0)];
    const { fn } = fake(() => json(F.functionsReply(bad)));
    const s = await fetchFunctions({ env: cfEnv, days: 1, fetch: fn, now: NOW });
    expect(s.available).toBe(true);
    expect(s.days.every((d: { requests: number }) => d.requests === 0)).toBe(true);
    const down = (async () => {
      throw new Error("boom " + TOKEN);
    }) as unknown as typeof fetch;
    const t = await fetchFunctions({ env: cfEnv, days: 1, fetch: down, now: NOW });
    expect(t.available).toBe(false);
    expect(JSON.stringify(t)).not.toContain(TOKEN);
  });
});

describe("fetchD1", () => {
  it("returns rows read and written per day and the storage size", async () => {
    const { fn, calls } = fake(({ body }) => json(body.includes("d1StorageAdaptiveGroups") ? F.storageReply([F.storageRow("2026-12-09", 1000), F.storageRow("2026-12-10", 2048)]) : F.d1Reply([F.d1Row("2026-12-10", 300, 40), F.d1Row("2026-12-09", 10, 5)])));
    const s = await fetchD1({ env: cfEnv, days: 2, fetch: fn, now: NOW });
    expect(s.available).toBe(true);
    expect(s.databaseId).toBe("20cbacad-c40a-4e7b-9a0e-3203078ecb3b");
    expect(s.days.map((d: { day: string }) => d.day)).toEqual(["2026-12-08", "2026-12-09", "2026-12-10"]);
    expect(s.days[2]).toMatchObject({ rowsRead: 300, rowsWritten: 40, readQueries: 50, writeQueries: 20 });
    expect(s.days[0]).toMatchObject({ rowsRead: 0, rowsWritten: 0 });
    expect(s.storage).toEqual({ available: true, latestBytes: 2048, days: [{ day: "2026-12-09", bytes: 1000 }, { day: "2026-12-10", bytes: 2048 }] });
    expect(calls.every((c) => c.body.includes("20cbacad-c40a-4e7b-9a0e-3203078ecb3b"))).toBe(true);
  });
  it("keeps rows when only storage fails, and is unavailable when rows fail", async () => {
    const a = fake(({ body }) => json(body.includes("d1StorageAdaptiveGroups") ? F.gqlError("no such field") : F.d1Reply([F.d1Row("2026-12-10", 1, 1)])));
    const s = await fetchD1({ env: cfEnv, days: 1, fetch: a.fn, now: NOW });
    expect(s.available).toBe(true);
    expect(s.storage.available).toBe(false);
    const b = fake(() => new Response("nope", { status: 401 }));
    const t = await fetchD1({ env: cfEnv, days: 1, fetch: b.fn, now: NOW });
    expect(t).toEqual({ available: false, reason: "Cloudflare answered HTTP 401" });
  });
});

describe("fetchCloudflare", () => {
  it("keeps the three sources independent when Analytics Engine fails", async () => {
    const { fn } = fake(({ body }) => (body.includes("d1AnalyticsAdaptiveGroups") ? json(F.d1Reply([])) : json(F.gqlError("denied"))));
    const c = await fetchCloudflare({ env: cfEnv, days: 1, fetch: fn, now: NOW });
    expect(c.d1.available).toBe(true);
    expect(c.functions.available).toBe(false);
    expect(c.analyticsEngine.available).toBe(false);
  });
  it("reports Analytics Engine data points per day", async () => {
    const { fn } = fake(({ body }) => json(body.includes("workersAnalyticsEngineAdaptiveGroups") ? F.aeReply([F.aeRow("2026-12-10", 1234), F.aeRow("2026-12-09", 10)]) : F.gqlError("x")));
    const c = await fetchCloudflare({ env: cfEnv, days: 2, fetch: fn, now: NOW });
    expect(c.analyticsEngine).toEqual({ available: true, dataset: "onetime_usage", days: [{ day: "2026-12-08", points: 0 }, { day: "2026-12-09", points: 10 }, { day: "2026-12-10", points: 1234 }] });
  });
});

describe("fetchAnalyticsEngine", () => {
  it("filters on the dataset and drops malformed rows", async () => {
    const { fn, calls } = fake(() => json(F.aeReply([F.aeRow("2026-12-10", 5), F.aeRow("garbage", 5), F.aeRow("2026-12-10", -1), null])));
    const s = await fetchAnalyticsEngine({ env: cfEnv, days: 1, fetch: fn, now: NOW });
    expect(s.days.at(-1)).toEqual({ day: "2026-12-10", points: 5 });
    expect(calls[0]?.body).toContain('dataset: \\"onetime_usage\\"');
  });
  it("is unavailable without env or on an error, without leaking the token", async () => {
    expect((await fetchAnalyticsEngine({ env: {}, days: 1, fetch: fake(() => json("{}")).fn, now: NOW })).available).toBe(false);
    const s = await fetchAnalyticsEngine({ env: cfEnv, days: 1, fetch: fake(() => json(F.gqlError("nope " + TOKEN))).fn, now: NOW });
    expect(s.available).toBe(false);
    expect(JSON.stringify(s)).not.toContain(TOKEN);
  });
});

describe("introspect", () => {
  it("lists dataset and field names only", async () => {
    const t = (name: string | null, kind = "OBJECT", of: unknown = null) => ({ name, kind, ofType: of });
    const { fn, calls } = fake((call) => {
      const body = JSON.parse(call.body).query as string;
      if (body.includes("__schema")) return json(JSON.stringify({ data: { __schema: { queryType: { fields: [{ name: "viewer", type: t("Viewer") }] } } } }));
      if (body.includes('__type(name: "Viewer")')) return json(JSON.stringify({ data: { __type: { fields: [{ name: "accounts", type: t(null, "LIST", t("Account")) }] } } }));
      if (body.includes('__type(name: "Account")')) return json(JSON.stringify({ data: { __type: { fields: [{ name: "pagesFunctionsInvocationsAdaptiveGroups", type: t(null, "LIST", t("PFGroup")) }, { name: "firewallRules", type: t("X") }] } } }));
      return json(JSON.stringify({ data: { __type: { fields: [{ name: "sum", type: t("PFSum") }, { name: "dimensions", type: t("PFDim") }] } } }));
    });
    const out = await introspect({ env: cfEnv, fetch: fn });
    expect(Object.keys(out)).toEqual(["pagesFunctionsInvocationsAdaptiveGroups"]);
    expect(out.pagesFunctionsInvocationsAdaptiveGroups.fields).toEqual(["sum", "dimensions"]);
    expect(calls.length).toBeGreaterThan(1);
  });
  it("walks real-shaped nested refs, long type names and scalar fields without throwing", async () => {
    const t = (name: string | null, kind = "OBJECT", of: unknown = null) => ({ name, kind, ofType: of });
    const long = "ViewerAccountPagesFunctionsInvocationsAdaptiveGroupsQuantilesAndSomethingVeryLongIndeedXXXXXXXXXXXXXX";
    expect(long.length).toBeGreaterThan(80);
    const { fn } = fake((call) => {
      const body = JSON.parse(call.body).query as string;
      const reply = (fields: unknown) => json(JSON.stringify({ data: { __type: { fields } } }));
      if (body.includes("__schema")) return json(JSON.stringify({ data: { __schema: { queryType: { fields: [{ name: "viewer", type: t("Viewer") }] } } } }));
      if (body.includes('__type(name: "Viewer")')) return reply([{ name: "accounts", type: t(null, "NON_NULL", t(null, "LIST", t(null, "NON_NULL", t("Account")))) }]);
      if (body.includes('__type(name: "Account")')) return reply([{ name: "workersAnalyticsEngineAdaptiveGroups", type: t(null, "LIST", t(null, "NON_NULL", t("AEGroup"))) }, { name: "pagesFunctionsInvocationsAdaptiveGroups", type: t(null, "LIST", t(null, "NON_NULL", t("PF"))) }]);
      if (body.includes('__type(name: "AEGroup")')) return reply([{ name: "count", type: t("Float", "SCALAR") }, { name: "confidence", type: t(null, "NON_NULL", t("Confidence", "SCALAR")) }, { name: "dimensions", type: t("AEDim") }]);
      if (body.includes('__type(name: "PF")')) return reply([{ name: "quantiles", type: t(long) }, { name: "min", type: t(null, "NON_NULL", t(null, "LIST", t(null, "NON_NULL", t(null, "LIST", t("Scalarish", "SCALAR"))))) }]);
      if (body.includes(`__type(name: "${long}")`)) return reply([{ name: "cpuTimeP50", type: t("Float", "SCALAR") }]);
      if (body.includes('__type(name: "AEDim")')) return reply([{ name: "date", type: t("Date", "SCALAR") }]);
      return reply(null); // a scalar has no fields
    });
    const out = await introspect({ env: cfEnv, fetch: fn });
    expect(out.workersAnalyticsEngineAdaptiveGroups).toEqual({ fields: ["count", "confidence", "dimensions"], dimensions: ["date"] });
    expect(out.pagesFunctionsInvocationsAdaptiveGroups.quantiles).toEqual(["cpuTimeP50"]);
  });
  it("unwraps Cloudflare's real wrapper types (name is an empty string) and the null-name variant", async () => {
    const real = { kind: "NON_NULL", name: "", ofType: { kind: "LIST", name: "", ofType: { kind: "NON_NULL", name: "", ofType: { kind: "OBJECT", name: "account", ofType: null } } } };
    const nulled = { kind: "NON_NULL", name: null, ofType: { kind: "LIST", name: null, ofType: { kind: "OBJECT", name: "account", ofType: null } } };
    for (const accounts of [real, nulled]) {
      const { fn } = fake((call) => {
        const body = JSON.parse(call.body).query as string;
        const reply = (fields: unknown) => json(JSON.stringify({ data: { __type: { fields } } }));
        if (body.includes("__schema")) return json(JSON.stringify({ data: { __schema: { queryType: { fields: [{ name: "viewer", type: { kind: "OBJECT", name: "viewer", ofType: null } }] } } } }));
        if (body.includes('__type(name: "viewer")')) return reply([{ name: "accounts", type: accounts }]);
        if (body.includes('__type(name: "account")')) return reply([{ name: "d1AnalyticsAdaptiveGroups", type: { kind: "LIST", name: "", ofType: { kind: "OBJECT", name: "grp", ofType: null } } }]);
        return reply([{ name: "count", type: { kind: "SCALAR", name: "Int", ofType: null } }]);
      });
      const out = await introspect({ env: cfEnv, fetch: fn });
      expect(out.d1AnalyticsAdaptiveGroups.fields).toEqual(["count"]);
    }
  });
  describe("sub-type failures", () => {
    const t = (name: string, kind = "OBJECT") => ({ name, kind, ofType: null });
    const build = (failWith: () => Response) =>
      fake((call) => {
        const body = JSON.parse(call.body).query as string;
        const reply = (fields: unknown) => json(JSON.stringify({ data: { __type: { fields } } }));
        if (body.includes("__schema")) return json(JSON.stringify({ data: { __schema: { queryType: { fields: [{ name: "viewer", type: t("V") }] } } } }));
        if (body.includes('__type(name: "V")')) return reply([{ name: "accounts", type: t("A") }]);
        if (body.includes('__type(name: "A")')) return reply([{ name: "d1AnalyticsAdaptiveGroups", type: t("G") }]);
        if (body.includes('__type(name: "G")')) return reply([{ name: "sum", type: t("S") }, { name: "max", type: t("M") }, { name: "dimensions", type: t("D") }]);
        if (body.includes('__type(name: "S")')) return failWith();
        if (body.includes('__type(name: "M")')) return reply([{ name: "x", type: t("Int", "SCALAR") }]);
        return reply([{ name: "date", type: t("Date", "SCALAR") }]);
      });
    it("records the failed sub-field by name, keeps going and marks a rate limit as incomplete", async () => {
      const { fn } = build(() => new Response("secret server text", { status: 429 }));
      const out = await introspect({ env: cfEnv, fetch: fn });
      const e = out.d1AnalyticsAdaptiveGroups;
      expect(e.errors).toEqual(["sum"]);
      expect(e.max).toEqual(["x"]);
      expect(e.dimensions).toEqual(["date"]);
      expect(out.incomplete).toBe(true);
      expect(JSON.stringify(out)).not.toContain("secret server text");
    });
    it("records a type that is not found without marking the run incomplete", async () => {
      const { fn } = build(() => json(JSON.stringify({ data: { __type: null } })));
      const out = await introspect({ env: cfEnv, fetch: fn });
      expect(out.d1AnalyticsAdaptiveGroups.errors).toEqual(["sum"]);
      expect(out.incomplete).toBeUndefined();
    });
  });
  it("says so when the token cannot introspect", async () => {
    const { fn } = fake(() => json(F.gqlError("introspection is disabled")));
    await expect(introspect({ env: cfEnv, fetch: fn })).rejects.toBeInstanceOf(DashboardError);
  });
});

describe("readKeyFile", () => {
  it("accepts a 0600 service-account key", () => {
    const k = readKeyFile(keyFile("ok.json", 0o600));
    expect(k.email).toBe(F.FAKE_KEY_EMAIL);
    expect(k.privateKey).toContain("BEGIN PRIVATE KEY");
  });
  it.each([[0o644], [0o640], [0o604], [0o660]])("refuses mode %o", (mode) => {
    const path = keyFile(`bad-${mode}.json`, mode);
    expect(() => readKeyFile(path)).toThrow(/0600/);
  });
  it("refuses a symlink, a missing file, junk and a wrong type, and never echoes the contents", () => {
    const real = keyFile("real.json", 0o600);
    symlinkSync(real, join(dir, "link.json"));
    expect(() => readKeyFile(join(dir, "link.json"))).toThrow(DashboardError);
    expect(() => readKeyFile(join(dir, "missing.json"))).toThrow(DashboardError);
    for (const content of ["{not json " + PEM, JSON.stringify({ type: "authorized_user", private_key: PEM }), JSON.stringify({ type: "service_account", client_email: "x" }), "x".repeat(200_000)]) {
      const path = keyFile("junk.json", 0o600, content);
      let msg = "";
      try {
        readKeyFile(path);
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).not.toBe("");
      expect(msg).not.toContain("PRIVATE");
      expect(msg).not.toContain("not json");
    }
  });
});

describe("makeJwt", () => {
  it("builds an RS256 token that verifies, with the analytics.readonly scope and the fixed audience", () => {
    const jwt = makeJwt({ email: F.FAKE_KEY_EMAIL, privateKey: PEM }, NOW);
    const [h, p, s] = jwt.split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(claims).toEqual({ iss: F.FAKE_KEY_EMAIL, scope: "https://www.googleapis.com/auth/analytics.readonly", aud: "https://oauth2.googleapis.com/token", iat: NOW.getTime() / 1000, exp: NOW.getTime() / 1000 + 3600 });
    const ok = createVerify("RSA-SHA256").update(`${h}.${p}`).verify(createPublicKey(PEM), Buffer.from(s, "base64url"));
    expect(ok).toBe(true);
  });
});

describe("fetchGa", () => {
  const env = (path: string) => ({ ONETIME_GA_PROPERTY_ID: F.GA_PROPERTY, ONETIME_GA_KEY_FILE: path });
  const route = ({ url, body }: Call) => {
    if (url === "https://oauth2.googleapis.com/token") return json(JSON.stringify({ access_token: "ya29.SECRETACCESS", expires_in: 3600, token_type: "Bearer" }));
    const b = JSON.parse(body);
    const dim = b.dimensions[0].name as string;
    if (dim === "date") return json(F.gaReport([["20261209"], ["20261210"]], [[3, 4, 9], [5, 6, 11]]));
    if (dim === "pagePath") return json(F.gaReport([["/how-it-works"], ["/privacy?x=1"], ["/ok/../x\u0000"]], [[4, 4, 9], [1, 1, 2], [1, 1, 1]]));
    if (dim === "sessionSource") return json(F.gaReport([["google", "organic"], ["(direct)", "(none)"]], [[2, 3, 4], [1, 1, 1]]));
    if (dim === "country") return json(F.gaReport([["Slovakia"]], [[3, 4, 5]]));
    return json(F.gaReport([["mobile"]], [[3, 4, 5]]));
  };
  it("exchanges a JWT, runs five reports and returns aggregates only", async () => {
    const { fn, calls } = fake(route);
    const s = await fetchGa({ env: env(keyFile("ga.json", 0o600)), days: 2, fetch: fn, now: NOW });
    expect(s.available).toBe(true);
    expect(s.days).toEqual([{ day: "2026-12-08", activeUsers: 0, sessions: 0, pageViews: 0 }, { day: "2026-12-09", activeUsers: 3, sessions: 4, pageViews: 9 }, { day: "2026-12-10", activeUsers: 5, sessions: 6, pageViews: 11 }]);
    expect(s.pages[0]).toEqual({ key: "/how-it-works", activeUsers: 4, sessions: 4, pageViews: 9 });
    expect(s.pages.map((p: { key: string }) => p.key)).toEqual(["/how-it-works", "/privacy"]);
    expect(s.sources[0]).toEqual({ key: "google / organic", activeUsers: 2, sessions: 3, pageViews: 4 });
    expect(s.countries[0].key).toBe("Slovakia");
    expect(s.devices[0].key).toBe("mobile");
    expect(calls[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(calls[0]!.body).toContain("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer");
    const reports = calls.slice(1);
    expect(reports.length).toBe(5);
    for (const r of reports) {
      expect(r.url).toBe(`https://analyticsdata.googleapis.com/v1beta/properties/${F.GA_PROPERTY}:runReport`);
      expect(r.headers.Authorization).toBe("Bearer ya29.SECRETACCESS");
    }
    expect(JSON.stringify(s)).not.toMatch(/SECRETACCESS|PRIVATE/);
  });
  it("ignores token_uri from the key file (host stays fixed)", async () => {
    const { fn, calls } = fake(route);
    await fetchGa({ env: env(keyFile("ga2.json", 0o600)), days: 1, fetch: fn, now: NOW });
    expect(calls.every((c) => /^https:\/\/(oauth2|analyticsdata)\.googleapis\.com\//.test(c.url))).toBe(true);
  });
  it("is unavailable without env, with a bad property id, a loose key mode, a refused token and a failed report", async () => {
    const good = keyFile("ga3.json", 0o600);
    const loose = keyFile("ga4.json", 0o644);
    const { fn, calls } = fake(route);
    expect((await fetchGa({ env: {}, days: 1, fetch: fn, now: NOW })).available).toBe(false);
    expect((await fetchGa({ env: { ONETIME_GA_PROPERTY_ID: "../x", ONETIME_GA_KEY_FILE: good }, days: 1, fetch: fn, now: NOW })).available).toBe(false);
    const l = await fetchGa({ env: env(loose), days: 1, fetch: fn, now: NOW });
    expect(l.available).toBe(false);
    expect(l.reason).toMatch(/0600/);
    expect(calls.length).toBe(0);
    const denied = fake(({ url }) => (url.includes("oauth2") ? new Response('{"error":"invalid_grant","private":"BODY"}', { status: 400 }) : json("{}")));
    const d = await fetchGa({ env: env(good), days: 1, fetch: denied.fn, now: NOW });
    expect(d).toEqual({ available: false, reason: "Google refused the sign-in (HTTP 400)" });
    const fail = fake((c) => (c.url.includes("oauth2") ? route(c) : new Response("err BODY", { status: 403 })));
    const f = await fetchGa({ env: env(good), days: 1, fetch: fail.fn, now: NOW });
    expect(f.available).toBe(false);
    expect(JSON.stringify(f)).not.toContain("BODY");
    const huge = fake((c) => (c.url.includes("oauth2") ? route(c) : new Response("x".repeat(MAX_REPLY_BYTES + 5))));
    expect((await fetchGa({ env: env(good), days: 1, fetch: huge.fn, now: NOW })).available).toBe(false);
  });
});

describe("derive", () => {
  const day = (d: string, views: number, c: number[], r: number[], g: number[]) => ({
    day: d, views,
    created: { text: c[0], "text-pass": c[1], file: c[2], "file-pass": c[3], unknown: c[4] },
    revealed: { text: r[0], "text-pass": r[1], file: r[2], "file-pass": r[3], unknown: r[4] },
    gone: { text: g[0], "text-pass": g[1], file: g[2], "file-pass": g[3], unknown: g[4] },
  });
  const usage = { available: true, days: [day("2026-12-08", 10, [4, 2, 2, 2, 0], [5, 0, 1, 0, 0], [1, 0, 0, 0, 1]), day("2026-12-09", 40, [10, 0, 0, 0, 0], [5, 0, 0, 0, 0], [0, 0, 0, 0, 0])] };
  const cloudflare = {
    functions: { available: true, days: [{ day: "2026-12-08", requests: 50_000, errors: 500 }, { day: "2026-12-09", requests: 20_000, errors: 0 }] },
    d1: { available: true, days: [{ day: "2026-12-08", rowsRead: 1_000_000, rowsWritten: 25_000 }, { day: "2026-12-09", rowsRead: 0, rowsWritten: 0 }] },
  };
  it("reports Analytics Engine points against the 100,000 per day", () => {
    const d = derive({ usage, cloudflare: { ...cloudflare, analyticsEngine: { available: true, days: [{ day: "2026-12-08", points: 25_000 }] } } });
    expect(d.quota.analyticsEnginePoints.perDay[0]).toEqual({ day: "2026-12-08", used: 25_000, limit: 100_000, share: 0.25 });
  });
  it("computes rates, shares, quota use, error rate and peaks", () => {
    const d = derive({ usage, cloudflare });
    expect(d.usage.totals).toMatchObject({ views: 50, created: 20, revealed: 11, gone: 2 });
    expect(d.usage.revealRate).toBeCloseTo(11 / 20, 4);
    expect(d.usage.goneShare).toBeCloseTo(2 / 13, 4);
    expect(d.usage.mix).toEqual({ text: 0.8, file: 0.2, passphrase: 0.2 });
    expect(d.usage.perDay[0]).toMatchObject({ day: "2026-12-08", revealRate: 0.6, goneShare: 2 / 8 });
    expect(d.quota.functionsRequests.perDay[0]).toEqual({ day: "2026-12-08", used: 50_000, limit: QUOTAS.functionsRequestsPerDay, share: 0.5 });
    expect(d.quota.d1RowsRead.perDay[0].share).toBe(0.2);
    expect(d.quota.d1RowsWritten.perDay[0].share).toBe(0.25);
    expect(d.quota.d1RowsWritten.maxShare).toBe(0.25);
    expect(d.quota.analyticsEnginePoints).toBeNull();
    expect(d.errors).toMatchObject({ requests: 70_000, errors: 500 });
    expect(d.errors.rate).toBeCloseTo(500 / 70_000, 6);
    expect(d.peaks.views).toEqual({ day: "2026-12-09", n: 40 });
    expect(d.peaks.created).toEqual({ day: "2026-12-08", n: 10 });
    expect(d.peaks.functionsRequests).toEqual({ day: "2026-12-08", n: 50_000 });
  });
  it("uses null, not NaN, when a denominator is zero, and skips sections that are unavailable", () => {
    const d = derive({ usage: { available: true, days: [day("2026-12-08", 0, [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0])] }, cloudflare: { functions: { available: false, reason: "x" }, d1: { available: false, reason: "x" } } });
    expect(d.usage.revealRate).toBeNull();
    expect(d.usage.goneShare).toBeNull();
    expect(d.usage.mix).toEqual({ text: null, file: null, passphrase: null });
    expect(d.quota).toBeNull();
    expect(d.errors).toBeNull();
    expect(derive({ usage: { available: false, reason: "x" } }).usage).toBeNull();
    expect(JSON.stringify(d)).not.toMatch(/NaN|Infinity/);
  });
  it("compares the last 7 days with the 7 before, or null when the window is too short", () => {
    const days = Array.from({ length: 15 }, (_, i) => day(`2026-12-${String(i + 1).padStart(2, "0")}`, i < 8 ? 10 : 20, [i < 8 ? 1 : 2, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]));
    const w = derive({ usage: { available: true, days } }).weekOverWeek;
    expect(w.views).toEqual({ current: 140, previous: 70, change: 1 });
    expect(derive({ usage: { available: true, days: days.slice(0, 10) } }).weekOverWeek.views).toBeNull();
  });
  it("covers GA sessions in peaks and week-over-week", () => {
    const gaDays = Array.from({ length: 14 }, (_, i) => ({ day: `2026-12-${String(i + 1).padStart(2, "0")}`, activeUsers: 1, sessions: i + 1, pageViews: 2 }));
    const d = derive({ ga: { available: true, days: gaDays } });
    expect(d.peaks.gaSessions).toEqual({ day: "2026-12-14", n: 14 });
    expect(d.weekOverWeek.gaSessions).toEqual({ current: 77, previous: 28, change: (77 - 28) / 28 });
  });
});

describe("collect", () => {
  const route = ({ url, body }: Call): Response => {
    if (url.includes("analytics_engine/sql")) return json(F.usageReply(["2026-12-09", "2026-12-10"]));
    if (url.includes("graphql")) return body.includes("d1AnalyticsAdaptiveGroups") ? json(F.d1Reply([F.d1Row("2026-12-10", 3, 1)])) : body.includes("d1StorageAdaptiveGroups") ? json(F.storageReply([F.storageRow("2026-12-10", 4096)])) : json(F.functionsReply([F.fnRow("2026-12-10T01:00:00Z", "success", 10, 0)]));
    if (url.includes("oauth2")) return json(JSON.stringify({ access_token: "ya29.testtoken" }));
    return json(F.gaReport([["20261210"]], [[1, 1, 1]]));
  };
  it("builds one snapshot with meta, every section and derived values", async () => {
    const { fn, calls } = fake(route);
    const env = { ...cfEnv, ONETIME_GA_PROPERTY_ID: F.GA_PROPERTY, ONETIME_GA_KEY_FILE: keyFile("c.json", 0o600) };
    const s = await collect({ env, days: 1, fetch: fn, now: NOW });
    expect(s.meta).toMatchObject({ generatedAt: NOW.toISOString(), days: 1, sources: { usage: true, functions: true, d1: true, analyticsEngine: false, ga: true } });
    expect(s.usage.available).toBe(true);
    expect(s.cloudflare.d1.storage.latestBytes).toBe(4096);
    expect(s.ga.available).toBe(true);
    expect(s.derived.usage.totals.created).toBeGreaterThan(0);
    const hosts = new Set(calls.map((c) => new URL(c.url).host));
    expect([...hosts].every((h) => ["api.cloudflare.com", "oauth2.googleapis.com", "analyticsdata.googleapis.com"].includes(h))).toBe(true);
    expect(JSON.stringify(s)).not.toMatch(/tok_|ya29|PRIVATE/);
  });
  it("still works with every source missing, and each failure stays in its own section", async () => {
    const { fn, calls } = fake(route);
    const none = await collect({ env: {}, days: 1, fetch: fn, now: NOW });
    expect(calls.length).toBe(0);
    expect(none.meta.sources).toEqual({ usage: false, functions: false, d1: false, analyticsEngine: false, ga: false });
    expect(none.usage.available).toBe(false);
    const half = fake((c) => (c.url.includes("analytics_engine") ? new Response("no", { status: 500 }) : route(c)));
    const s = await collect({ env: cfEnv, days: 1, fetch: half.fn, now: NOW });
    expect(s.usage).toEqual({ available: false, reason: "Cloudflare answered HTTP 500" });
    expect(s.cloudflare.d1.available).toBe(true);
    expect(s.ga.available).toBe(false);
  });
});

describe("tools/dashboard-data.mjs", () => {
  const run = (args: string[], environment: Record<string, string>) =>
    new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const child = spawn(process.execPath, [join(ROOT, "tools", "dashboard-data.mjs"), ...args], { env: { PATH: process.env.PATH ?? "", ...environment }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (code) => resolve({ code, out, err }));
    });
  it("exits 2 for a token in argv, with no network", async () => {
    const r = await run(["--token", TOKEN], {});
    expect(r.code).toBe(2);
    expect(r.err + r.out).not.toContain(TOKEN);
  });
  it("prints a snapshot with every source unavailable when no env is set", async () => {
    const r = await run(["--days", "1"], {});
    expect(r.code).toBe(0);
    const s = JSON.parse(r.out);
    expect(s.meta.sources.usage).toBe(false);
    expect(s.usage.available).toBe(false);
  });
  it("never removes a file it did not create (temp name collision)", async () => {
    const { writeSnapshot } = await import("../../tools/dashboard-core.mjs");
    const out = join(dir, "coll.json");
    const other = `${out}.fixed.tmp`;
    writeFileSync(other, "not ours");
    expect(() => writeSnapshot(out, "data", () => "fixed")).toThrow(DashboardError);
    const { readFileSync, existsSync } = await import("node:fs");
    expect(readFileSync(other, "utf8")).toBe("not ours");
    expect(existsSync(out)).toBe(false);
    writeSnapshot(out, "data");
    expect(readFileSync(out, "utf8")).toBe("data");
  });
  it("makes an existing --out file 0600 too", async () => {
    const out = join(dir, "old.json");
    writeFileSync(out, "old");
    chmodSync(out, 0o644);
    const r = await run(["--days", "1", "--out", out], {});
    expect(r.code).toBe(0);
    const { statSync } = await import("node:fs");
    expect(statSync(out).mode & 0o777).toBe(0o600);
  });
  it("writes --out with mode 0600", async () => {
    const out = join(dir, "snap.json");
    const r = await run(["--days", "1", "--out", out], {});
    expect(r.code).toBe(0);
    expect(r.out).toBe("");
    const { statSync, readFileSync } = await import("node:fs");
    expect(statSync(out).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(out, "utf8")).meta.days).toBe(1);
  });
});
