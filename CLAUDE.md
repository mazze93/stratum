# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run check              # typecheck every workspace (tsc --noEmit)
npm test                   # vitest: core/test, worker/test, cli/test
npm run test:reference     # Python oracle: 16 invariants + canonical, binding, recheck-bindings tests
npm run validate:trace     # load + project data/genesis-trace.jsonl through the oracle
npm run dev                # wrangler dev (worker + static assets, local)
npm run deploy             # wrangler deploy — outward-facing; never without explicit approval
node scripts/check-version.mjs  # one version everywhere (package.json ×4, landing masthead, CHANGELOG)

npx vitest run core/test/invariants.test.ts              # one test file
npx vitest run -t "port boundary"                        # one describe/test by name
python3 scripts/validate-trace.py data/stele-trace.jsonl  # validate any trace
python3 scripts/validate-trace.py data/genesis-trace.jsonl --json  # projection JSON (golden-file format)
```

CI (`.github/workflows/ci.yml`, Node 24) runs check → test → test:reference → validate:trace, then two gates that catch most stray PRs: **every** `data/*-trace.jsonl` must validate (not just genesis), and `docs/DECISIONS.md` must equal `python3 scripts/render-decisions.py` output byte-for-byte. Other workflows: `codeql.yml`; `recheck.yml` (runs `scripts/recheck-bindings.py`, which re-runs every own-repo `reproducible_check` binding at its pinned commit in a clean worktree); `release.yml` (on a `v*` tag: version gate → cosign-signed + attested bundle → npm publish of `@stratum-ledger/cli` from the approval-gated `npm-publish` environment; `workflow_dispatch` = rehearsal, no signing or publishing). Release steps: `docs/RELEASING.md`.

## What this is

An **epistemic decision ledger**. The thesis: agentic systems conflate *generation* with *authority* — whatever an LLM writes down becomes "true" by persistence. Stratum stores only immutable append-only events and **derives** everything else.

Two rules govern nearly every design question here:

1. **Evidence and claim never merge.** `evidence[]` is checkable (file hash, test exit, diff SHA, signed approval, policy-authority signature); `claim` is prose and is never authoritative. `evidence.checked_at == null` means *cited, not checked* — and only checked evidence counts, everywhere, including quorum.
2. **Status is a fold over the log, never a stored field.** `status_at(event, epoch)` folds transition markers (verification, supersession, contradiction, ratification, rejection, dispute, trust_root_revoked) ordered by logical `seq`. Wall-clock `timestamp` is metadata and is ignored by every projection path. Projection is a pure function of the log at an epoch.

Authority tiers: `authoritative_verified` (evidence checked) · `authoritative_axiomatic` (authority-declared — trust roots, ratifications, which carry no evidence by nature) · `authoritative_provisional` (pending/under review) · `narrative` (prose gloss). Keeping axiomatic distinct from verified was a real defect fix — do not collapse them.

`docs/MEMORY_MODEL.md` is the normative contract (rev 3). Read it before changing anything in `core/` or `reference/`.

## Architecture

Dual implementation, one semantics:

- **`reference/tessera_projection.py`** — the Python oracle. Executable spec. 16 invariants in `test_tessera_projection.py`.
- **`core/`** (`@stratum/core`, TypeScript) — the runtime source of truth for Worker and CLI. `contract.ts` (event types + guards), `log.ts` (EpisodicLog), `projection.ts` (Tessera projection, authority, revision chains), `serialize.ts` (wire records).
- **`core/test/cross-validation.test.ts`** — the two implementations must project the genesis trace **byte-identically** to `data/genesis-projection.golden.json`. This test is simultaneously the port check and the empirical ontology validation MEMORY_MODEL §8 names as the open risk. If you change projection semantics, regenerate the golden file deliberately (`npm run validate:trace -- --json >| data/genesis-projection.golden.json`) and say why.

Trust layer (ADR-003, `data/trust-trace.jsonl`, `tp-*`): `checked_at` and `signer` strings were writer assertions, so evidence is now *bound* and records are content-addressed.

- **`core/src/canonical.ts`** ↔ **`reference/canonical.py`** — RFC 8785 (JCS) canonical bytes, fail-closed on non-finite numbers and lone surrogates. Both are pinned to `data/canonical.golden.json` by `core/test/canonical.test.ts`, so hashes and signatures agree across languages.
- **`core/src/chain.ts`** — a hash chain over persisted records, kept in the storage layer so events stay `seq`-free. It catches edits, reorders, and middle deletions. A dropped *tail* is still a valid chain, so only an anchored head digest catches that. `anchorVerdict` (twin: `anchor_verdict` in `reference/canonical.py`) judges a log against an anchor: `extends` / `truncated` / `forked`, over normalized wire records only.
- **`worker/src/anchor.ts`** (ADR-004, R2) — a Cron Trigger anchors each `ANCHOR_LOGS` log's head to checkmate's forward-only hub, never on the write path. Inert until the `CHECKMATE_CLIENT_ID` / `CHECKMATE_CLIENT_SECRET` secrets exist. Stratum's local verdict is the label of record, not the hub's 409 kind. Pure of Cloudflare imports; `worker/test/anchor.test.ts` drives it against a port of checkmate's `handleLedgerAnchor`.
- **`schemas/event.v2.schema.json`** — the normative wire schema. `core/test/schema.test.ts` asserts that its key set equals what core actually enforces.

Deployment surface:

- **`worker/`** — Hono adapter (`index.ts`) that stays thin; the Durable Objects own correctness. `StratumLogDO` (one per log) is the single-writer gate: appends serialize in its single-threaded scope and every contract guard runs there, at one door, before anything persists. `PlaygroundGateDO` rate-limits sandbox creation. `auth.ts` sets visibility: `demo` = public read / authed write, `playground-*` = public read+write, everything else = authed both ways. Guard violation → HTTP 409, parse → 400, unauthorized → 401.
- **`atrium/public/`** — static assets served by the same Worker (`assets.directory` in `worker/wrangler.jsonc`, with `run_worker_first: ["/api/*"]`). Vanilla ES modules, self-hosted fonts, **no build step**. `/` is the public landing plate (`index.html` + `landing.css` + `landing.js`); `/atrium/index.html` is the control room (`app.js`, `api.js`, `theme.js`, `styles.css`); `/home/` is the private-ledger overview ("Your ledgers"). All asset references are **root-absolute** (`/app.js`, `/fonts/…`) — keep them that way, it is what makes the pages relocatable.
- **`cli/bin/stratum.mjs`** — zero-dependency Node CLI (published as `@stratum-ledger/cli`; ships `bin/` + `lib/`), the primary daily capture surface. Config at `~/.config/stratum/config.json`. Exit codes: 0 ok · 1 error · **2 reserved for guard refusals** (contract violation / HTTP 409). Refuses to send a bearer token over plaintext http.
- **`cli/lib/ingress.mjs`** (wrapped as `stratum emit` / `stratum outbox`) — the single door for *automated* writers (hooks, plugins, scripts), still zero-dependency. Evidence is produced here by running the check and binding its exit code to the pinned commit, never supplied by the caller. Ratification requires a TTY and the event id typed back. Masking happens before anything is canonicalized, hashed, or queued. The event id is a digest of the canonical record, so retries are idempotent. Failed writes queue in a per-log outbox. Extra exit codes: **3** unrecorded (queued) · **4** ratification without a human gesture. Wire contract: `docs/API.md` (cites source lines; where it disagrees with the source, the doc is the bug).

## Conventions

- **Generated files — never hand-edit.** `docs/DECISIONS.md` comes from `scripts/render-decisions.py`. The landing page's stratigraphic figure is baked between the `GENERATED STRATA` markers in `atrium/public/index.html` by `scripts/render-strata-svg.mjs` (piped a projection JSON); it shares its drawing module `atrium/public/strata-draw.js` with the browser's live enhancement, so there is one source of truth for the figure. `data/genesis-projection.golden.json` is generated by the oracle; `data/canonical.golden.json` by `scripts/render-canonical-golden.py`. `docs/API.citations.json` pins each `path:line` citation in `docs/API.md` to a digest of the lines it names (`node scripts/api-citations.mjs --write`, ig-008); `npm test` fails when cited lines change, so re-read them before re-pinning.
- **This project dogfoods itself.** Real decisions are recorded as events in `data/*-trace.jsonl` (genesis = this repo's own construction; stele = cross-project use; trust = ADR-003 `tp-*`; workspace = ops/housekeeping on the repo itself `wt-*`; plus atrium and ingress, and per-session traces for significant work). Write the decision when it is made with `birth_status: pending_evidence`, then append a `verification` event with **checked** evidence once it actually lands. Persisted events omit `seq` — reload reassigns it. Every trace must pass `scripts/validate-trace.py`.
- **Foreclosures are first-class.** Roads not taken get `foreclosure` events with `ghost_edges` in the shadow, and a reopen condition. The record is expected to show where you didn't sail.
- **ADR numbering:** the MEMORY_MODEL/ADR-002 collision is resolved (genesis event `sb-009`) — the contract keeps its MEMORY_MODEL identity, ADR-001/002 keep their numbers. ADR-003 (trust primitives) and ADR-004 (off-system anchor) exist, so the next new ADR is **ADR-005**.
- **CI / GitHub Actions.** SHA-pin every third-party action (full commit SHA + trailing `# vN`), never a mutable tag; Dependabot's `github-actions` ecosystem keeps the pins current. Use Node-24 action majors (currently `actions/checkout` v7.0.1 and `actions/setup-node` v7.0.0 — read the pins from `.github/workflows/`; v4 is deprecated Node 20). Lint with `actionlint .github/workflows/*.yml`. Stage *required* branch-protection checks behind their precondition: CodeQL becomes required only after its first green run on `main`; require-signed-commits only after every commit source (including Dependabot) lands verified — signing is SSH (`gpg.format=ssh`), and the key is registered on GitHub (an unregistered key reads as unverified and blocks every PR — cf. stele `st-001`, atrium `at-033`).
- **Posture: MAX.** Deploying publishes to stratum.mazzeleczzare.com. Confirm before any outward-facing action; never print tokens.
- **Merging to `main` is a production deploy.** Workers Builds runs `npx wrangler deploy` on every push to `main`; other branches only upload versions that serve no traffic. Treat a merge exactly like `npm run deploy`.
- **The local checkout is production's mirror (tp-032).** `~/Projects/cognitive/stratum` stays on `main`, fast-forwarded to `origin/main`, so it matches what is deployed. The installed `stratum` CLI links into its `cli/`, so whatever it has checked out is what every session runs. All development happens in a worktree at `~/Projects/tools/worktrees/stratum-<branch>`, never in the main checkout, and reaches `main` only through a reviewed PR.
- **Versioning and releases.** SemVer; while `0.x`, a minor bump may break (mark it **Breaking** in `CHANGELOG.md`). Root `package.json` is the version source; `scripts/check-version.mjs` holds every other statement to it in CI. Tags are annotated and SSH-signed (`git tag -s`), and a ruleset forbids moving or deleting `v*` tags — so rehearse before tagging, and a failed tagged run is fixed by re-running failed jobs (credential faults) or a new patch version (code faults). See `docs/RELEASING.md`.
