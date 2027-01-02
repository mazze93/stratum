#!/usr/bin/env node
/**
 * The landing page may only advertise an install path that works for a
 * stranger. Reads the CLI command from atrium/public/index.html, performs it
 * in a throwaway prefix, and runs the installed `stratum`.
 *
 * Only one command shape is accepted (signed release bundle, downloaded then
 * installed). npm-registry and Homebrew commands are refused until they are
 * real; extend parseInstall() when that changes. Page text never reaches a shell.
 *
 *   node scripts/check-install.mjs      # needs network
 * Exit: 0 works · 1 missing, unsupported, or broken
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const COMMAND =
  /^curl -fLO (https:\/\/github\.com\/mazze93\/stratum\/releases\/download\/v(\d+\.\d+\.\d+)\/(stratum-v\2\.tar\.gz)) && npm i -g \.\/\3$/;

export function parseInstall(html) {
  const block = html.match(/<p class="install-alt[^>]*>([\s\S]*?)<\/p>/)?.[1];
  if (!block) throw new Error("no .install-alt block on the landing page");
  const commands = [...block.matchAll(/<code>([\s\S]*?)<\/code>/g)].map((m) => m[1].replaceAll("&amp;", "&"));
  if (commands.length !== 1) throw new Error(`expected 1 CLI install command, found ${commands.length}: ${commands.join(" | ")}`);
  const match = commands[0].match(COMMAND);
  if (!match) throw new Error(`unsupported install command: ${commands[0]}`);
  return { url: match[1], version: match[2], file: match[3] };
}

async function install({ url, version, file }) {
  const dir = mkdtempSync(join(tmpdir(), "stratum-install-"));
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
    writeFileSync(join(dir, file), Buffer.from(await response.arrayBuffer()));
    const prefix = join(dir, "prefix");
    mkdirSync(prefix);
    execFileSync("npm", ["i", "-g", "--prefix", prefix, `./${file}`], { cwd: dir, stdio: "inherit" });
    const got = execFileSync(join(prefix, "bin", "stratum"), ["--version"], { encoding: "utf8" }).trim();
    if (got !== version) throw new Error(`installed stratum reports ${got}, page advertises ${version}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const target = parseInstall(readFileSync(new URL("../atrium/public/index.html", import.meta.url), "utf8"));
    await install(target);
    console.log(`✓ the advertised install yields stratum ${target.version}`);
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exit(1);
  }
}
