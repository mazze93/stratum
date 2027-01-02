#!/usr/bin/env node
/**
 * Hold docs/API.md's source citations to the source (ig-001).
 *
 * API.md cites a source line for every statement, as `path:range[, range…]`
 * inside backticks. A citation goes stale silently: an edit above it shifts
 * the lines, and the page keeps pointing at whatever now sits there. This
 * script pins each citation to a sha256 of the exact lines it names, in
 * docs/API.citations.json, and fails when:
 *
 *   - a citation is not a full repo path (a bare `index.ts` is ambiguous),
 *   - a cited file is missing, or a range runs past its end,
 *   - a citation has no pin, or a pin has no citation,
 *   - the cited lines no longer hash to their pin.
 *
 * A failure means: re-read the cited lines, move the citation in API.md if the
 * code moved, fix the prose if the behaviour changed, then re-pin with
 * --write. Re-pinning without re-reading defeats the check, as regenerating a
 * golden file without looking does (CLAUDE.md, generated files).
 *
 * Zero dependencies. Pure functions are exported for tests; side effects
 * (reading files, writing the pin file, exiting) live in main() only.
 *
 * Usage:
 *   node scripts/api-citations.mjs            check; exit 0 ok, 1 drift
 *   node scripts/api-citations.mjs --write    re-pin every citation
 *   Options: --root DIR  --doc PATH  --pins PATH   (paths relative to root)
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------- parsing

/** A backticked `path:range` citation. Ranges are `N` or `N-M`, comma-separated. */
const CITATION = /`([A-Za-z0-9_./-]+\.(?:ts|mjs|js|py|jsonc?)):(\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*)`/g;

/**
 * Every citation in the doc, in order, de-duplicated by its exact text.
 * @param {string} doc
 * @returns {{key: string, path: string, ranges: [number, number][]}[]}
 */
export function parseCitations(doc) {
  const seen = new Map();
  for (const m of doc.matchAll(CITATION)) {
    const key = `${m[1]}:${m[2].replace(/\s+/g, "")}`;
    if (seen.has(key)) continue;
    const ranges = m[2].split(",").map((r) => {
      const [a, b = a] = r.trim().split("-").map(Number);
      return /** @type {[number, number]} */ ([a, b]);
    });
    seen.set(key, { key, path: m[1], ranges });
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------- digests

/**
 * sha256 over the cited lines, joined with "\n", ranges separated by "\n--\n".
 * Returns an error string instead of a digest when a range is invalid.
 * @param {string} source file contents
 * @param {[number, number][]} ranges 1-based, inclusive
 * @returns {{digest?: string, error?: string}}
 */
export function digestRanges(source, ranges) {
  const lines = source.split("\n");
  // A trailing newline ends the last line; it does not start another one.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const parts = [];
  for (const [a, b] of ranges) {
    if (a < 1 || b < a) return { error: `range ${a}-${b} is empty or backwards` };
    if (b > lines.length) return { error: `range ${a}-${b} runs past the end (${lines.length} lines)` };
    parts.push(lines.slice(a - 1, b).join("\n"));
  }
  return { digest: createHash("sha256").update(parts.join("\n--\n")).digest("hex") };
}

// ---------------------------------------------------------------- check

/**
 * Compare citations against pins. Pure: file contents come from readSource.
 * @param {ReturnType<typeof parseCitations>} citations
 * @param {Record<string, string>} pins key → digest
 * @param {(path: string) => string | null} readSource null when missing
 * @returns {string[]} problems; empty means every citation holds
 */
export function checkCitations(citations, pins, readSource) {
  const problems = [];
  const keys = new Set(citations.map((c) => c.key));
  for (const c of citations) {
    if (!c.path.includes("/")) {
      problems.push(`${c.key}: cite the full repo path, not a bare file name`);
      continue;
    }
    const source = readSource(c.path);
    if (source === null) {
      problems.push(`${c.key}: ${c.path} does not exist`);
      continue;
    }
    const { digest, error } = digestRanges(source, c.ranges);
    if (error) problems.push(`${c.key}: ${error}`);
    else if (!(c.key in pins)) problems.push(`${c.key}: not pinned (re-read it, then --write)`);
    else if (pins[c.key] !== digest) problems.push(`${c.key}: cited lines changed since pinned (re-read; move the cite or fix the prose; then --write)`);
  }
  for (const key of Object.keys(pins)) {
    if (!keys.has(key)) problems.push(`${key}: pinned but no longer cited (--write drops it)`);
  }
  return problems;
}

/**
 * Pins for every valid citation. Throws on any citation --write can't pin.
 * @param {ReturnType<typeof parseCitations>} citations
 * @param {(path: string) => string | null} readSource
 * @returns {Record<string, string>}
 */
export function buildPins(citations, readSource) {
  const pins = {};
  for (const c of citations) {
    if (!c.path.includes("/")) throw new Error(`${c.key}: cite the full repo path, not a bare file name`);
    const source = readSource(c.path);
    if (source === null) throw new Error(`${c.key}: ${c.path} does not exist`);
    const { digest, error } = digestRanges(source, c.ranges);
    if (error) throw new Error(`${c.key}: ${error}`);
    pins[c.key] = digest;
  }
  return pins;
}

// ---------------------------------------------------------------- main

function arg(argv, name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}

function main(argv) {
  const root = resolve(arg(argv, "--root", fileURLToPath(new URL("..", import.meta.url))));
  const docPath = resolve(root, arg(argv, "--doc", "docs/API.md"));
  const pinsPath = resolve(root, arg(argv, "--pins", "docs/API.citations.json"));
  const readSource = (p) => {
    const full = resolve(root, p);
    return full.startsWith(root) && existsSync(full) ? readFileSync(full, "utf8") : null;
  };
  const citations = parseCitations(readFileSync(docPath, "utf8"));

  if (argv.includes("--write")) {
    const pins = buildPins(citations, readSource);
    writeFileSync(pinsPath, JSON.stringify({
      comment: "Generated by scripts/api-citations.mjs --write. sha256 of the lines each docs/API.md citation names. Re-read before re-pinning.",
      citations: pins,
    }, null, 2) + "\n");
    console.log(`pinned ${citations.length} citation(s)`);
    return 0;
  }

  const pins = existsSync(pinsPath) ? JSON.parse(readFileSync(pinsPath, "utf8")).citations ?? {} : {};
  const problems = checkCitations(citations, pins, readSource);
  if (problems.length) {
    console.error(`docs/API.md: ${problems.length} citation problem(s):\n  ` + problems.join("\n  "));
    return 1;
  }
  console.log(`docs/API.md: ${citations.length} citation(s) hold`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
