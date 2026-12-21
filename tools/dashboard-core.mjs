// Pure parts of the dashboard data collector (docs/dashboard.md): argument checks, the fixed GraphQL and GA queries,
// reply parsers, derived metrics and the one snapshot. No dependencies. Tokens and the key file come from the
// environment only and never appear in a message. The entry point is tools/dashboard-data.mjs. Not shipped in any dist.
import { createSign, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { fetchStats, MAX_DAYS, readCapped, StatsError } from "./stats-core.mjs";

export const DEFAULT_DAYS = 14;
export const D1_DATABASE_ID = "20cbacad-c40a-4e7b-9a0e-3203078ecb3b";
// Free-plan daily quotas (CLAUDE.md "Known open points", Cloudflare Workers and D1 pricing).
export const QUOTAS = { functionsRequestsPerDay: 100_000, d1RowsReadPerDay: 5_000_000, d1RowsWrittenPerDay: 100_000, analyticsEnginePointsPerDay: 100_000 };
const CF_GRAPHQL = "https://api.cloudflare.com/client/v4/graphql";
const GA_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GA_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const KEY_FILE_MAX_BYTES = 20_000;
const KINDS = ["text", "text-pass", "file", "file-pass", "unknown"];

/** A refusal or failure that is safe to print. Extends StatsError so the entry point treats both alike. */
export class DashboardError extends StatsError {
  constructor(message, code = 5, kind = "other") {
    super(message, code);
    this.name = "DashboardError";
    this.kind = kind;
  }
}

const ENV_HINT = "pass tokens and the key file path in the environment (ONETIME_STATS_TOKEN, ONETIME_GA_KEY_FILE), never as an argument";

export function parseArgs(argv) {
  let days = DEFAULT_DAYS;
  let out = null;
  let introspectFlag = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const name = arg.split("=")[0];
    if (name === "--token" || name === "--key" || name === "--account" || name === "--property" || (name !== "--out" && arg.length >= 40)) throw new StatsError(ENV_HINT, 2);
    if (name === "--introspect") {
      introspectFlag = true;
    } else if (name === "--days" || name === "--out") {
      const inline = arg.includes("=");
      const value = inline ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (value === undefined || value === "") throw new StatsError(`${name} needs a value`, 2);
      if (name === "--days") {
        if (value.length >= 40) throw new StatsError(ENV_HINT, 2);
        if (!/^[1-9]\d{0,2}$/.test(value) || Number(value) > MAX_DAYS) throw new StatsError(`--days takes a whole number from 1 to ${MAX_DAYS}`, 2);
        days = Number(value);
      } else {
        out = value;
      }
    } else {
      throw new StatsError("usage: node tools/dashboard-data.mjs [--days N] [--out file] [--introspect]", 2);
    }
  }
  return { days, out, introspect: introspectFlag };
}

const DAY_MS = 86_400_000;
const dayOf = (date) => date.toISOString().slice(0, 10);
export const dayList = (days, now) => Array.from({ length: days + 1 }, (_, i) => dayOf(new Date(now.getTime() - (days - i) * DAY_MS)));

/** Text that is safe to show: printable ASCII, no markup, the token removed, capped. */
function safeText(text, secrets = []) {
  let out = String(text);
  for (const secret of secrets) if (secret) out = out.split(secret).join("[hidden]");
  return out.replace(/[^\x20-\x7e]/g, " ").replace(/[<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** What a caller may show for a thrown error: our own messages, never anything from the network layer. */
const reasonOf = (error) => (error instanceof StatsError ? error.message : "unexpected error");
const unavailable = (reason) => ({ available: false, reason });
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const int = (v) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

// ---- Cloudflare GraphQL ----------------------------------------------------------------------------------------

function cfCredentials(env) {
  const account = env.ONETIME_STATS_ACCOUNT_ID;
  const token = env.ONETIME_STATS_TOKEN;
  if (typeof account !== "string" || !/^[0-9a-f]{32}$/i.test(account)) throw new DashboardError("set ONETIME_STATS_ACCOUNT_ID to the 32-character account id", 2);
  if (typeof token !== "string" || !/^[\x21-\x7e]{8,200}$/.test(token)) throw new DashboardError("set ONETIME_STATS_TOKEN to the read-only API token", 2);
  return { account, token };
}

/** Windows of at most 7 days from the start of the first day to now (Pages Functions metrics are limited to a week). */
export function cfWindows(days, now) {
  const start = Date.parse(`${dayOf(new Date(now.getTime() - days * DAY_MS))}T00:00:00.000Z`);
  const windows = [];
  for (let from = start; from < now.getTime(); from += 7 * DAY_MS) {
    windows.push({ start: new Date(from).toISOString(), end: new Date(Math.min(from + 7 * DAY_MS, now.getTime())).toISOString() });
  }
  return windows;
}

async function cfGraphql(env, query, doFetch) {
  const { token } = cfCredentials(env);
  let text;
  try {
    const response = await doFetch(CF_GRAPHQL, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new DashboardError(`Cloudflare answered HTTP ${response.status}`, 5, "transport");
    }
    text = await readCapped(response);
  } catch (error) {
    if (error instanceof StatsError) throw error;
    throw new DashboardError("could not reach Cloudflare", 5, "transport");
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new DashboardError("the Cloudflare answer was not JSON");
  }
  if (body === null || typeof body !== "object") throw new DashboardError("the Cloudflare answer was not JSON");
  if (Array.isArray(body.errors) && body.errors.length > 0) {
    throw new DashboardError(`Cloudflare GraphQL refused the query: ${safeText(body.errors[0]?.message ?? "no message", [token])}`, 5, "graphql");
  }
  return body.data;
}

function accountNode(data, dataset) {
  const rows = data?.viewer?.accounts?.[0]?.[dataset];
  if (!Array.isArray(rows)) throw new DashboardError("the Cloudflare answer had no data list", 5, "graphql");
  return rows;
}

function functionsQuery(dataset, account, window, last) {
  const end = last ? "datetime_leq" : "datetime_lt";
  return (
    `{ viewer { accounts(filter: {accountTag: "${account}"}) { ${dataset}(limit: 10000, filter: {datetime_geq: "${window.start}", ${end}: "${window.end}"}) {` +
    ` sum { requests errors subrequests } quantiles { cpuTimeP50 cpuTimeP99 } dimensions { datetime status${dataset === "workersInvocationsAdaptive" ? " scriptName" : ""} } } } } }`
  );
}

function aggregateFunctions(rows, days, now, scriptPrefix) {
  const byDay = new Map(dayList(days, now).map((day) => [day, { day, requests: 0, errors: 0, subrequests: 0, cpuP50Us: 0, cpuP99Us: 0, statuses: {}, _w: 0 }]));
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const datetime = row.dimensions?.datetime;
    if (typeof datetime !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(datetime)) continue;
    const script = row.dimensions?.scriptName;
    if (scriptPrefix !== null && !(typeof script === "string" && script.startsWith(scriptPrefix))) continue;
    const target = byDay.get(datetime.slice(0, 10));
    const requests = int(row.sum?.requests);
    if (target === undefined || requests === null) continue;
    target.requests += requests;
    target.errors += int(row.sum?.errors) ?? 0;
    target.subrequests += int(row.sum?.subrequests) ?? 0;
    const p50 = num(row.quantiles?.cpuTimeP50);
    if (p50 !== null) {
      target.cpuP50Us += p50 * requests;
      target._w += requests;
    }
    target.cpuP99Us = Math.max(target.cpuP99Us, num(row.quantiles?.cpuTimeP99) ?? 0);
    const status = row.dimensions?.status;
    if (typeof status === "string" && /^[A-Za-z]{1,40}$/.test(status)) target.statuses[status] = (target.statuses[status] ?? 0) + requests;
  }
  return [...byDay.values()].map(({ _w, ...d }) => ({ ...d, cpuP50Us: _w > 0 ? d.cpuP50Us / _w : 0 }));
}

/** Pages Functions invocations per UTC day. cpuP50Us is request-weighted over hourly buckets, cpuP99Us the largest bucket p99 (CPU time is in microseconds). */
export async function fetchFunctions({ env, days, fetch: doFetch = fetch, now = new Date() }) {
  let account;
  try {
    ({ account } = cfCredentials(env));
  } catch (error) {
    return unavailable(reasonOf(error));
  }
  const windows = cfWindows(days, now);
  let reason = "no data";
  for (const dataset of ["pagesFunctionsInvocationsAdaptiveGroups", "workersInvocationsAdaptive"]) {
    try {
      const rows = [];
      for (const [i, window] of windows.entries()) rows.push(...accountNode(await cfGraphql(env, functionsQuery(dataset, account, window, i === windows.length - 1), doFetch), dataset));
      return { available: true, dataset, days: aggregateFunctions(rows, days, now, dataset === "workersInvocationsAdaptive" ? "pages-worker--" : null) };
    } catch (error) {
      reason = reasonOf(error);
      if (!(error instanceof DashboardError) || error.kind !== "graphql") break;
    }
  }
  return unavailable(reason);
}

const d1Filter = (now, days) => `{date_geq: "${dayOf(new Date(now.getTime() - days * DAY_MS))}", date_leq: "${dayOf(now)}", databaseId: "${D1_DATABASE_ID}"}`;

/** D1 rows read and written per UTC day for the `onetime` database, plus its size. */
export async function fetchD1({ env, days, fetch: doFetch = fetch, now = new Date() }) {
  let account;
  try {
    ({ account } = cfCredentials(env));
  } catch (error) {
    return unavailable(reasonOf(error));
  }
  const wrap = (dataset, inner) => `{ viewer { accounts(filter: {accountTag: "${account}"}) { ${dataset}(limit: 10000, filter: ${d1Filter(now, days)}) { ${inner} dimensions { date } } } } }`;
  let rows;
  try {
    rows = accountNode(await cfGraphql(env, wrap("d1AnalyticsAdaptiveGroups", "sum { readQueries writeQueries rowsRead rowsWritten }"), doFetch), "d1AnalyticsAdaptiveGroups");
  } catch (error) {
    return unavailable(reasonOf(error));
  }
  const byDay = new Map(dayList(days, now).map((day) => [day, { day, readQueries: 0, writeQueries: 0, rowsRead: 0, rowsWritten: 0 }]));
  for (const row of rows) {
    const date = row?.dimensions?.date;
    const target = typeof date === "string" ? byDay.get(date) : undefined;
    if (target === undefined) continue;
    for (const key of ["readQueries", "writeQueries", "rowsRead", "rowsWritten"]) target[key] += int(row.sum?.[key]) ?? 0;
  }
  let storage;
  try {
    const stored = accountNode(await cfGraphql(env, wrap("d1StorageAdaptiveGroups", "max { databaseSizeBytes }"), doFetch), "d1StorageAdaptiveGroups");
    const list = [];
    for (const row of stored) {
      const date = row?.dimensions?.date;
      const bytes = int(row?.max?.databaseSizeBytes);
      if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && bytes !== null) list.push({ day: date, bytes });
    }
    list.sort((a, b) => a.day.localeCompare(b.day));
    storage = { available: true, latestBytes: list.length > 0 ? list[list.length - 1].bytes : null, days: list };
  } catch (error) {
    storage = unavailable(reasonOf(error));
  }
  return { available: true, databaseId: D1_DATABASE_ID, days: [...byDay.values()], storage };
}

export async function fetchCloudflare(opts) {
  const [functions, d1] = [await fetchFunctions(opts), await fetchD1(opts)];
  return {
    functions,
    d1,
    analyticsEngine: await fetchAnalyticsEngine(opts),
  };
}

const AE_DATASET = "onetime_usage";

/** Analytics Engine data points written to `onetime_usage` per UTC day (workersAnalyticsEngineAdaptiveGroups, verified 2026-12-16). */
export async function fetchAnalyticsEngine({ env, days, fetch: doFetch = fetch, now = new Date() }) {
  let account;
  try {
    ({ account } = cfCredentials(env));
  } catch (error) {
    return unavailable(reasonOf(error));
  }
  const query = `{ viewer { accounts(filter: {accountTag: "${account}"}) { workersAnalyticsEngineAdaptiveGroups(limit: 10000, filter: {dataset: "${AE_DATASET}", date_geq: "${dayOf(new Date(now.getTime() - days * DAY_MS))}", date_leq: "${dayOf(now)}"}) { count dimensions { date } } } } }`;
  let rows;
  try {
    rows = accountNode(await cfGraphql(env, query, doFetch), "workersAnalyticsEngineAdaptiveGroups");
  } catch (error) {
    return unavailable(reasonOf(error));
  }
  const byDay = new Map(dayList(days, now).map((day) => [day, { day, points: 0 }]));
  for (const row of rows) {
    const date = row?.dimensions?.date;
    const target = typeof date === "string" ? byDay.get(date) : undefined;
    const count = int(row?.count);
    if (target !== undefined && count !== null) target.points += count;
  }
  return { available: true, dataset: AE_DATASET, days: [...byDay.values()] };
}

const TYPE_NAME = /^[A-Za-z0-9_]{1,200}$/;
/** Name of the object type behind NON_NULL/LIST wrappers; null for scalars, enums, unnamed or oddly named types. */
const baseType = (type) => {
  let t = type;
  // Wrappers are NON_NULL / LIST; Cloudflare gives them name "" (others give null).
  const wrapper = (x) => x.kind === "NON_NULL" || x.kind === "LIST" || x.name == null || x.name === "";
  for (let i = 0; i < 8 && t && typeof t === "object" && wrapper(t); i++) t = t.ofType;
  if (!t || typeof t.name !== "string" || !TYPE_NAME.test(t.name)) return null;
  return t.kind === "SCALAR" || t.kind === "ENUM" ? null : t.name;
};
const TYPE_REF = "name kind ofType { name kind ofType { name kind ofType { name kind ofType { name kind ofType { name kind } } } } }";

/** Field names (never values) of the Cloudflare datasets this tool uses, so a wrong guess can be fixed. */
export async function introspect({ env, fetch: doFetch = fetch }) {
  const fieldsOf = async (typeName) => {
    if (typeof typeName !== "string" || !TYPE_NAME.test(typeName)) throw new DashboardError("unexpected type name");
    const data = await cfGraphql(env, `{ __type(name: "${typeName}") { fields { name type { ${TYPE_REF} } } } }`, doFetch);
    const fields = data?.__type?.fields;
    if (!Array.isArray(fields)) throw new DashboardError("introspection is not allowed for this token", 5, "notfound");
    return fields.filter((f) => typeof f?.name === "string" && /^[A-Za-z0-9_]{1,80}$/.test(f.name));
  };
  const schema = await cfGraphql(env, `{ __schema { queryType { fields { name type { ${TYPE_REF} } } } } }`, doFetch);
  const viewer = schema?.__schema?.queryType?.fields?.find((f) => f.name === "viewer");
  const viewerType = baseType(viewer?.type);
  if (viewerType === null) throw new DashboardError("introspection is not allowed for this token");
  const accountType = baseType((await fieldsOf(viewerType)).find((f) => f.name === "accounts")?.type);
  if (accountType === null) throw new DashboardError("introspection found no accounts type");
  const wanted = /^(pagesFunctions|workersInvocationsAdaptive$|workersAnalyticsEngine|d1)/;
  const result = {};
  for (const dataset of (await fieldsOf(accountType)).filter((f) => wanted.test(f.name))) {
    const nodeType = baseType(dataset.type);
    if (nodeType === null) continue;
    const fields = await fieldsOf(nodeType);
    const entry = { fields: fields.map((f) => f.name) };
    for (const f of fields) {
      const inner = baseType(f.type);
      if (["sum", "max", "min", "quantiles", "dimensions", "avg"].includes(f.name) && inner !== null) {
        try {
          entry[f.name] = (await fieldsOf(inner)).map((x) => x.name);
        } catch (error) {
          if (!(error instanceof DashboardError)) throw error; // one unreadable sub-type must not hide the others
          (entry.errors ??= []).push(f.name); // names only, never the reply
          // Any sub-type error other than "notfound" (rate limit, HTTP, permission refusal) marks the whole run incomplete.
          if (error.kind !== "notfound") result.incomplete = true;
        }
      }
    }
    result[dataset.name] = entry;
  }
  return result;
}

/** Writes `text` to `out` through a fresh 0600 temp file renamed over it. Only a temp file this call created is ever removed. */
export function writeSnapshot(out, text, suffix = () => randomBytes(8).toString("hex")) {
  const fresh = `${out}.${suffix()}.tmp`;
  let fd;
  try {
    fd = openSync(fresh, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  } catch {
    throw new DashboardError("could not create the temporary output file (it may already exist)");
  }
  try {
    const data = Buffer.from(text);
    let written = 0;
    while (written < data.length) written += writeSync(fd, data, written);
    const f = fd;
    fd = undefined; // cleared first: a failing close must not be repeated, and the unlink below must still run
    closeSync(f);
    renameSync(fresh, out);
  } catch {
    try {
      if (fd !== undefined) closeSync(fd);
    } catch {}
    try {
      unlinkSync(fresh);
    } catch {}
    throw new DashboardError("could not write the output file");
  }
}

// ---- Google Analytics Data API ---------------------------------------------------------------------------------

/** Reads a service-account key. Refused unless it is a regular file (not a link) with mode 0600 or stricter. Messages never include the path or contents. */
export function readKeyFile(path) {
  let fd;
  try {
    if (lstatSync(path).isSymbolicLink()) throw new DashboardError("the key file must not be a symbolic link");
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new DashboardError("the key file is not a regular file");
    if ((stat.mode & 0o077) !== 0) throw new DashboardError("the key file must be mode 0600 or stricter (chmod 600)");
    if (stat.size > KEY_FILE_MAX_BYTES) throw new DashboardError("the key file is too large to be a service-account key");
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < stat.size) {
      const n = readSync(fd, buffer, read, stat.size - read, null);
      if (n === 0) break;
      read += n;
    }
    let parsed;
    try {
      parsed = JSON.parse(buffer.subarray(0, read).toString("utf8"));
    } catch {
      throw new DashboardError("the key file is not valid JSON");
    }
    const email = parsed?.client_email;
    const privateKey = parsed?.private_key;
    if (parsed?.type !== "service_account" || typeof email !== "string" || !/^[\w.+-]{1,100}@[\w.-]{1,200}$/.test(email) || typeof privateKey !== "string" || !privateKey.includes("PRIVATE KEY")) {
      throw new DashboardError("the key file is not a service-account key");
    }
    return { email, privateKey };
  } catch (error) {
    if (error instanceof StatsError) throw error;
    throw new DashboardError("could not read the key file");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** The signed assertion for the OAuth token exchange (RS256, read-only analytics scope, the fixed Google audience). */
export function makeJwt({ email, privateKey }, now) {
  const iat = Math.floor(now.getTime() / 1000);
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: email, scope: GA_SCOPE, aud: GA_TOKEN_URL, iat, exp: iat + 3600 })}`;
  try {
    return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(privateKey).toString("base64url")}`;
  } catch {
    throw new DashboardError("the key file holds no usable private key");
  }
}

async function googleFetch(doFetch, url, init, failure) {
  let response;
  try {
    response = await doFetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new DashboardError("could not reach Google");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new DashboardError(failure(response.status));
  }
  try {
    return await readCapped(response);
  } catch (error) {
    if (error instanceof StatsError) throw error;
    throw new DashboardError("could not read the Google answer");
  }
}

const GA_METRICS = ["activeUsers", "sessions", "screenPageViews"].map((name) => ({ name }));
const gaInt = (v) => (typeof v === "string" && /^\d{1,12}$/.test(v) ? Number(v) : 0);

function parseGaRows(text, keyOf) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new DashboardError("the Google answer was not JSON");
  }
  if (body === null || typeof body !== "object") throw new DashboardError("the Google answer was not JSON");
  const out = [];
  for (const row of Array.isArray(body.rows) ? body.rows : []) {
    const key = keyOf((row?.dimensionValues ?? []).map((d) => (typeof d?.value === "string" ? d.value : "")));
    if (key === null) continue;
    const m = (row?.metricValues ?? []).map((v) => gaInt(v?.value));
    out.push({ key, activeUsers: m[0] ?? 0, sessions: m[1] ?? 0, pageViews: m[2] ?? 0 });
  }
  return out;
}

const cleanPath = (values) => {
  const path = values[0]?.split(/[?#]/)[0] ?? "";
  return /^\/[A-Za-z0-9\-._~/]{0,100}$/.test(path) && !path.includes("..") ? path : null;
};
const textKey = (pattern) => (values) => (values.length > 0 && values.every((v) => pattern.test(v)) ? values.join(" / ") : null);

/** Google Analytics 4 for the info site: per-day totals and the top 10 pages, sources, countries and devices. */
export async function fetchGa({ env, days, fetch: doFetch = fetch, now = new Date() }) {
  const property = env.ONETIME_GA_PROPERTY_ID;
  const keyPath = env.ONETIME_GA_KEY_FILE;
  if (typeof property !== "string" || !/^\d{1,15}$/.test(property)) return unavailable("set ONETIME_GA_PROPERTY_ID to the numeric GA4 property id");
  if (typeof keyPath !== "string" || keyPath === "" || keyPath.length > 500) return unavailable("set ONETIME_GA_KEY_FILE to the path of the service-account key");
  try {
    const key = readKeyFile(keyPath);
    const tokenText = await googleFetch(
      doFetch,
      GA_TOKEN_URL,
      { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: makeJwt(key, now) }).toString() },
      (status) => `Google refused the sign-in (HTTP ${status})`,
    );
    let access;
    try {
      access = JSON.parse(tokenText)?.access_token;
    } catch {
      access = undefined;
    }
    if (typeof access !== "string" || !/^[\w.~+/-]{8,2048}=*$/.test(access)) throw new DashboardError("Google sent no usable access token");
    const report = async (dimensions, orderBy, limit, keyOf) =>
      parseGaRows(
        await googleFetch(
          doFetch,
          `https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
            body: JSON.stringify({ dateRanges: [{ startDate: `${days}daysAgo`, endDate: "today" }], dimensions: dimensions.map((name) => ({ name })), metrics: GA_METRICS, orderBys: [{ metric: { metricName: orderBy }, desc: true }], limit }),
          },
          (status) => `Google Analytics answered HTTP ${status}`,
        ),
        keyOf,
      );
    const perDay = await report(["date"], "sessions", days + 1, (v) => (/^\d{8}$/.test(v[0]) ? `${v[0].slice(0, 4)}-${v[0].slice(4, 6)}-${v[0].slice(6)}` : null));
    const top = async (dimensions, orderBy, keyOf) => (await report(dimensions, orderBy, 10, keyOf)).slice(0, 10);
    const map = new Map(dayList(days, now).map((day) => [day, { day, activeUsers: 0, sessions: 0, pageViews: 0 }]));
    for (const { key, ...m } of perDay) if (map.has(key)) map.set(key, { day: key, ...m });
    return {
      available: true,
      days: [...map.values()],
      pages: await top(["pagePath"], "screenPageViews", cleanPath),
      sources: await top(["sessionSource", "sessionMedium"], "sessions", textKey(/^[\x20-\x7e]{1,64}$/)),
      countries: await top(["country"], "sessions", textKey(/^[\p{L}\p{M} .,'()-]{1,64}$/u)),
      devices: await top(["deviceCategory"], "sessions", textKey(/^[A-Za-z ]{1,20}$/)),
    };
  } catch (error) {
    return unavailable(reasonOf(error));
  }
}

// ---- Derived metrics -------------------------------------------------------------------------------------------

const round = (x) => Math.round(x * 1e6) / 1e6;
const ratio = (a, b) => (b > 0 ? round(a / b) : null);
const sumKinds = (o) => KINDS.reduce((n, k) => n + (o?.[k] ?? 0), 0);

function peak(days, pick) {
  let best = null;
  for (const d of days) {
    const n = pick(d);
    if (n > 0 && (best === null || n > best.n)) best = { day: d.day, n };
  }
  return best;
}

/** Last 7 entries against the 7 before; null when fewer than 14 entries. The newest entry is today, so it can be partial. */
function weekOverWeek(days, pick) {
  if (days.length < 14) return null;
  const sum = (slice) => slice.reduce((n, d) => n + pick(d), 0);
  const current = sum(days.slice(-7));
  const previous = sum(days.slice(-14, -7));
  return { current, previous, change: previous > 0 ? round((current - previous) / previous) : null };
}

function quotaSection(days, pick, limit) {
  const perDay = days.map((d) => ({ day: d.day, used: pick(d), limit, share: round(pick(d) / limit) }));
  return { limit, perDay, maxShare: perDay.reduce((m, d) => Math.max(m, d.share), 0) };
}

export function derive({ usage, cloudflare, ga }) {
  const fn = cloudflare?.functions?.available ? cloudflare.functions.days : null;
  const d1 = cloudflare?.d1?.available ? cloudflare.d1.days : null;
  const ae = cloudflare?.analyticsEngine?.available ? cloudflare.analyticsEngine.days : null;
  const u = usage?.available ? usage.days : null;
  const g = ga?.available ? ga.days : null;

  let usageOut = null;
  if (u !== null) {
    const row = (d) => ({ created: sumKinds(d.created), revealed: sumKinds(d.revealed), gone: sumKinds(d.gone) });
    const total = (k) => u.reduce((n, d) => n + sumKinds(d[k]), 0);
    const totals = { views: u.reduce((n, d) => n + d.views, 0), created: total("created"), revealed: total("revealed"), gone: total("gone") };
    const kind = (...ks) => u.reduce((n, d) => n + ks.reduce((m, k) => m + (d.created[k] ?? 0), 0), 0);
    usageOut = {
      totals,
      revealRate: ratio(totals.revealed, totals.created),
      goneShare: ratio(totals.gone, totals.revealed + totals.gone),
      mix: { text: ratio(kind("text", "text-pass"), totals.created), file: ratio(kind("file", "file-pass"), totals.created), passphrase: ratio(kind("text-pass", "file-pass"), totals.created) },
      perDay: u.map((d) => {
        const r = row(d);
        return { day: d.day, ...r, revealRate: ratio(r.revealed, r.created), goneShare: ratio(r.gone, r.revealed + r.gone) };
      }),
    };
  }

  const quota = fn === null && d1 === null && ae === null ? null : {
    functionsRequests: fn === null ? null : quotaSection(fn, (d) => d.requests, QUOTAS.functionsRequestsPerDay),
    d1RowsRead: d1 === null ? null : quotaSection(d1, (d) => d.rowsRead, QUOTAS.d1RowsReadPerDay),
    d1RowsWritten: d1 === null ? null : quotaSection(d1, (d) => d.rowsWritten, QUOTAS.d1RowsWrittenPerDay),
    analyticsEnginePoints: ae === null ? null : quotaSection(ae, (d) => d.points, QUOTAS.analyticsEnginePointsPerDay),
  };

  let errors = null;
  if (fn !== null) {
    const requests = fn.reduce((n, d) => n + d.requests, 0);
    const errs = fn.reduce((n, d) => n + d.errors, 0);
    errors = { requests, errors: errs, rate: ratio(errs, requests), perDay: fn.map((d) => ({ day: d.day, requests: d.requests, errors: d.errors, rate: ratio(d.errors, d.requests) })) };
  }

  const series = {
    views: [u, (d) => d.views],
    created: [u, (d) => sumKinds(d.created)],
    revealed: [u, (d) => sumKinds(d.revealed)],
    functionsRequests: [fn, (d) => d.requests],
    gaSessions: [g, (d) => d.sessions],
  };
  const peaks = { views: null, created: null, revealed: null, functionsRequests: null, d1RowsRead: null, d1RowsWritten: null, gaSessions: null };
  for (const [name, [days, pick]] of Object.entries(series)) if (days !== null) peaks[name] = peak(days, pick);
  if (d1 !== null) {
    peaks.d1RowsRead = peak(d1, (d) => d.rowsRead);
    peaks.d1RowsWritten = peak(d1, (d) => d.rowsWritten);
  }
  const wow = Object.fromEntries(Object.entries(series).map(([name, [days, pick]]) => [name, days === null ? null : weekOverWeek(days, pick)]));
  return { usage: usageOut, quota, errors, peaks, weekOverWeek: wow };
}

// ---- The snapshot ----------------------------------------------------------------------------------------------

/** One JSON snapshot: meta, each source (or `{ available: false, reason }`), and the derived metrics. No request leaves for a source whose env is missing. */
export async function collect({ env, days, fetch: doFetch = fetch, now = new Date() }) {
  let usage;
  try {
    usage = { available: true, days: await fetchStats({ env, days, fetch: doFetch, now }) };
  } catch (error) {
    usage = unavailable(reasonOf(error));
  }
  const cloudflare = await fetchCloudflare({ env, days, fetch: doFetch, now });
  const ga = await fetchGa({ env, days, fetch: doFetch, now });
  return {
    meta: {
      generatedAt: now.toISOString(),
      days,
      sources: { usage: usage.available, functions: cloudflare.functions.available, d1: cloudflare.d1.available, analyticsEngine: cloudflare.analyticsEngine.available, ga: ga.available },
    },
    usage,
    cloudflare,
    ga,
    derived: derive({ usage, cloudflare, ga }),
  };
}
