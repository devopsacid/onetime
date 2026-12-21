export const DEFAULT_DAYS: number;
export const D1_DATABASE_ID: string;
export const QUOTAS: { functionsRequestsPerDay: number; d1RowsReadPerDay: number; d1RowsWrittenPerDay: number; analyticsEnginePointsPerDay: number };
export class DashboardError extends Error {
  code: number;
  kind: string;
}
export type Env = Record<string, string | undefined>;
export interface Opts {
  env: Env;
  days: number;
  fetch?: typeof fetch;
  now?: Date;
}
export type Unavailable = { available: false; reason: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Section = any;
export function parseArgs(argv: string[]): { days: number; out: string | null; introspect: boolean };
export function dayList(days: number, now: Date): string[];
export function cfWindows(days: number, now: Date): { start: string; end: string }[];
export function fetchFunctions(opts: Opts): Promise<Section>;
export function fetchD1(opts: Opts): Promise<Section>;
export function fetchAnalyticsEngine(opts: Opts): Promise<Section>;
export function fetchCloudflare(opts: Opts): Promise<{ functions: Section; d1: Section; analyticsEngine: Section }>;
export function introspect(opts: { env: Env; fetch?: typeof fetch }): Promise<Record<string, Section> & { incomplete?: boolean }>;
export function writeSnapshot(out: string, text: string, suffix?: () => string): void;
export function readKeyFile(path: string): { email: string; privateKey: string };
export function makeJwt(key: { email: string; privateKey: string }, now: Date): string;
export function fetchGa(opts: Opts): Promise<Section>;
export function derive(input: { usage?: Section; cloudflare?: Section; ga?: Section }): Section;
export function collect(opts: Opts): Promise<Section>;
