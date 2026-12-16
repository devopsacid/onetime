#!/usr/bin/env node
// One JSON snapshot for the owner's dashboard (docs/dashboard.md). Private, run by the owner; not shipped in any dist.
//
//   ONETIME_STATS_ACCOUNT_ID=... ONETIME_STATS_TOKEN=... ONETIME_GA_PROPERTY_ID=... ONETIME_GA_KEY_FILE=...
//     node tools/dashboard-data.mjs [--days N] [--out file] [--introspect]
//
// Every source is optional: a missing variable or a failed request makes that section `{ available: false, reason }`.
// Tokens and the key file path come from the environment only; a token-like argument is refused.
import { writeFileSync, renameSync, rmSync } from "node:fs";
import { collect, introspect, parseArgs } from "./dashboard-core.mjs";
import { StatsError } from "./stats-core.mjs";

try {
  const { days, out, introspect: look } = parseArgs(process.argv.slice(2));
  const text = JSON.stringify(look ? await introspect({ env: process.env }) : await collect({ env: process.env, days }), null, 2) + "\n";
  if (out === null) process.stdout.write(text);
  else {
    // A fresh 0600 file renamed over the target: the mode of an existing file is never kept and no 0644 window exists.
    const fresh = `${out}.${process.pid}.tmp`;
    try {
      writeFileSync(fresh, text, { mode: 0o600, flag: "wx" });
      renameSync(fresh, out);
    } finally {
      rmSync(fresh, { force: true });
    }
  }
} catch (error) {
  if (error instanceof StatsError) {
    console.error(`dashboard-data: ${error.message}`);
    process.exit(error.code);
  }
  console.error("dashboard-data: unexpected error");
  process.exit(1);
}
