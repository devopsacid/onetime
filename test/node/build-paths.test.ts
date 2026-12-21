// The build scripts must turn file: URLs into paths with fileURLToPath. `URL#pathname` yields "/D:/..." on
// Windows and keeps percent-escapes everywhere, so a checkout under a path with a space or a non-ASCII
// character reproduces the same class of bug on Linux.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROOT, tempDir } from "./helpers";

describe("build scripts and file paths", () => {
  let base: ReturnType<typeof tempDir>;
  let copy = "";

  beforeAll(() => {
    base = tempDir("onetime-build-paths-");
    copy = join(base.path, "a dir é");
    mkdirSync(copy);
    for (const name of ["package.json", "tsconfig.json", "tools", "cli", "server", "src"]) {
      cpSync(join(ROOT, name), join(copy, name), { recursive: true });
    }
    symlinkSync(realpathSync(join(ROOT, "node_modules")), join(copy, "node_modules"), "junction");
  });

  afterAll(() => base.remove());

  it.each([
    ["build-cli.mjs", "dist/cli/onetime.mjs"],
    ["build-server.mjs", "dist-server/server.mjs"],
  ])("%s builds from a directory whose name needs URL escaping", (script, output) => {
    const env = { ...process.env };
    delete env.ONETIME_SITE;
    const run = spawnSync(process.execPath, [join(copy, "tools", script)], { cwd: copy, env, encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(existsSync(join(copy, output))).toBe(true);
  });

  it("no tool uses the pathname of a file: URL as a path", () => {
    const tools = join(ROOT, "tools");
    const offenders = readdirSync(tools)
      .filter((name) => name.endsWith(".mjs"))
      .filter((name) => /import\.meta\.url\)\s*\.pathname|\bout\)\s*\.pathname/.test(readFileSync(join(tools, name), "utf8")));
    expect(offenders).toEqual([]);
  });
});
