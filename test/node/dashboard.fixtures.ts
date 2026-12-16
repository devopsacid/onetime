// Fixture replies for tools/dashboard-core.mjs: one per source, shaped like the real APIs.
export const ACCOUNT = "0123456789abcdef0123456789abcdef";
export const TOKEN = "tok_" + "Z".repeat(36);
export const NOW = new Date("2026-12-10T12:00:00Z");
export const GA_PROPERTY = "123456789";

export const usageReply = (days: string[]) => {
  const data: unknown[] = [];
  for (const [i, day] of days.entries()) {
    data.push({ day, event: "view", label: "app", n: String(100 + i * 10) });
    data.push({ day, event: "create", label: "text", n: String(8 + i) });
    data.push({ day, event: "create", label: "text-pass", n: "2" });
    data.push({ day, event: "create", label: "file", n: "1" });
    data.push({ day, event: "reveal", label: "text", n: String(6 + i) });
    data.push({ day, event: "reveal", label: "file", n: "1" });
    data.push({ day, event: "gone", label: "unknown", n: "2" });
  }
  return JSON.stringify({ meta: [], data, rows: data.length });
};

export const functionsReply = (rows: unknown[]) => JSON.stringify({ data: { viewer: { accounts: [{ pagesFunctionsInvocationsAdaptiveGroups: rows }] } }, errors: null });
export const workersReply = (rows: unknown[]) => JSON.stringify({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: rows }] } }, errors: null });
export const fnRow = (datetime: string, status: string, requests: number, errors: number, p50 = 1200, p99 = 9000, scriptName?: string) => ({
  sum: { requests, errors, subrequests: requests * 2 },
  quantiles: { cpuTimeP50: p50, cpuTimeP99: p99 },
  dimensions: { datetime, status, ...(scriptName === undefined ? {} : { scriptName }) },
});

export const d1Reply = (rows: unknown[]) => JSON.stringify({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: rows }] } }, errors: null });
export const d1Row = (date: string, rowsRead: number, rowsWritten: number) => ({ sum: { readQueries: 50, writeQueries: 20, rowsRead, rowsWritten }, dimensions: { date } });
export const storageReply = (rows: unknown[]) => JSON.stringify({ data: { viewer: { accounts: [{ d1StorageAdaptiveGroups: rows }] } }, errors: null });
export const storageRow = (date: string, bytes: number) => ({ max: { databaseSizeBytes: bytes }, dimensions: { date } });
export const aeReply = (rows: unknown[]) => JSON.stringify({ data: { viewer: { accounts: [{ workersAnalyticsEngineAdaptiveGroups: rows }] } }, errors: null });
export const aeRow = (date: string, count: number) => ({ count, dimensions: { date } });
export const gqlError = (message: string) => JSON.stringify({ data: null, errors: [{ message }] });

export const gaReport = (dimension: string[][], metrics: number[][]) =>
  JSON.stringify({
    rows: dimension.map((d, i) => ({ dimensionValues: d.map((value) => ({ value })), metricValues: metrics[i]!.map((v) => ({ value: String(v) })) })),
    rowCount: dimension.length,
  });

// A throwaway RSA key made for tests only (generated in the test, never stored).
export const FAKE_KEY_EMAIL = "dash@example-project.iam.gserviceaccount.com";
