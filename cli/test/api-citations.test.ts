/**
 * docs/API.md's `path:line` citations hold against the source (ig-001).
 *
 * The first test is the gate on the real doc. The rest drive
 * scripts/api-citations.mjs against scratch repos, one per way a citation can
 * go wrong, so each refusal is shown to fire.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vitest";

const script = fileURLToPath(new URL("../../scripts/api-citations.mjs", import.meta.url));

// ---------------------------------------------------------------- helpers

function run(args: string[]) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

const scratchRoots: string[] = [];
afterAll(() => {
  for (const root of scratchRoots) rmSync(root, { recursive: true, force: true });
});

/** A scratch repo with one source file and a doc; returns its root. Removed after the suite. */
function scratch(source: string, doc: string): string {
  const root = mkdtempSync(join(tmpdir(), "api-cites-"));
  scratchRoots.push(root);
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "src/app.ts"), source);
  writeFileSync(join(root, "docs/API.md"), doc);
  return root;
}

const SOURCE = "const a = 1;\nconst token = 'x';\nexport {};\n";

// ---------------------------------------------------------------- the real doc

test("every citation in docs/API.md holds against its pin", () => {
  const r = run([]);
  expect(r.out).toMatch(/citation\(s\) hold/);
  expect(r.code).toBe(0);
});

// ---------------------------------------------------------------- refusals

test("a line inserted above a citation is caught (the drift ig-001 suffered)", () => {
  const root = scratch(SOURCE, "The token (`src/app.ts:2`).\n");
  expect(run(["--root", root, "--write"]).code).toBe(0);
  expect(run(["--root", root]).code).toBe(0);
  writeFileSync(join(root, "src/app.ts"), "// new header\n" + SOURCE);
  const r = run(["--root", root]);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/src\/app\.ts:2: cited lines changed/);
});

test("an unpinned citation is refused", () => {
  const root = scratch(SOURCE, "The token (`src/app.ts:2`).\n");
  const r = run(["--root", root]);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/not pinned/);
});

test("a pin whose citation was removed is refused", () => {
  const root = scratch(SOURCE, "The token (`src/app.ts:2`).\n");
  run(["--root", root, "--write"]);
  writeFileSync(join(root, "docs/API.md"), "No citations now.\n");
  const r = run(["--root", root]);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/pinned but no longer cited/);
});

test("a bare file name, a missing file and a range past the end are refused", () => {
  const root = scratch(SOURCE, "(`app.ts:1`) (`src/gone.ts:1`) (`src/app.ts:2-40`)\n");
  const r = run(["--root", root]);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/app\.ts:1: cite the full repo path/);
  expect(r.out).toMatch(/src\/gone\.ts does not exist/);
  expect(r.out).toMatch(/runs past the end/);
  expect(run(["--root", root, "--write"]).code).not.toBe(0);
});

test("the empty string after a file's final newline is not a citable line", () => {
  const root = scratch(SOURCE, "(`src/app.ts:4`)\n");
  expect(run(["--root", root, "--write"]).code).not.toBe(0);
  const r = run(["--root", root]);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/runs past the end \(3 lines\)/);
});
