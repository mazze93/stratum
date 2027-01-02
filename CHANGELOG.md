# Changelog

All notable changes to Stratum. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). While the version is
`0.x`, a **minor** bump may break things, and breaking changes are marked
**Breaking**.

The decision record behind each change lives in the traces (`data/*-trace.jsonl`),
projected to [docs/DECISIONS.md](docs/DECISIONS.md). Ids in brackets point there.

## [Unreleased]

### Fixed

- The landing page advertised npm and Homebrew installs that never existed. It
  now gives the signed release bundle, which installs on npm 10, 11 and 12.
- `SECURITY.md` no longer describes an npm package as published.
- CI runs the landing page's CLI install command and fails if it doesn't yield a
  working `stratum` (`scripts/check-install.mjs`).

### Added

- Off-system anchor of each log's head (ADR-004, trust-primitives R2): a
  15-minute Cron Trigger sends each `ANCHOR_LOGS` log's head digest to checkmate's
  forward-only hub, so a dropped tail or a rewritten chain is refused there and
  recorded as a critical incident. Inert until the `CHECKMATE_CLIENT_ID` /
  `CHECKMATE_CLIENT_SECRET` Worker secrets exist. [tp-035..038]
- `anchorVerdict` (`@stratum/core`) and its oracle twin `anchor_verdict`: judge
  a log against an anchor as `extends`, `truncated` or `forked`. The genesis chain
  prefixes at rows 1 and 10 are pinned in `data/canonical.golden.json`.
- `StratumLogDO.anchorPoint(rows)`: the stored, load-verified chain value at a row.

## [0.5.0] — 2026-11-13

Signed, attested GitHub release bundle. The planned npm publish failed with
`EOTP`; the v0.5.0 npm manifest also has an invalid bin entry. Do not retry that
publish. A corrected package requires a new patch release.

### Breaking

- **CLI: there is no default log.** Every command that touches a log needs
  `--log`, `STRATUM_LOG`, or a configured log, and refuses otherwise. A silent
  fallback is how decisions landed in the wrong log. [tp-031, tp-032]
- **Evidence is bound (event schema v2).** `stratum verify --run` runs the check
  and binds its exit code (and optional input and output digests) to the pinned
  commit. A typed `checked_at` timestamp is no longer evidence of a check.
  `--ref` still writes legacy v1 evidence, labelled *unbound*. [ADR-003, tp-*]

### Added

- npm release workflow for `@stratum-ledger/cli` (first publish failed); `stratum --version`.
- `stratum emit` and `stratum outbox`: one ingress door for automated writers
  (hooks, plugins, scripts). Checks run locally, ids are deterministic, and
  ratification needs a human at a terminal. Wire contract: [docs/API.md](docs/API.md).
- Trust primitives (ADR-003):
  - RFC 8785 canonical bytes and SHA-256 in both implementations;
  - hash-chained storage with a head digest;
  - atomic Durable Object persistence.
- `scripts/recheck-bindings.py` and a scheduled workflow that re-run every
  recorded check at its pinned commit.
- Atrium: a private-ledger overview page (`/home/`).
- Release pipeline (`.github/workflows/release.yml`):
  - version gate;
  - cosign keyless signature and GitHub build-provenance attestation over the bundle;
  - npm publish from an approval-gated environment;
  - a no-publish rehearsal mode.
- `scripts/check-version.mjs`: one version everywhere it is stated, checked in CI.

### Fixed

- The release bundle now includes `cli/lib/` and `cli/package.json`. Without them,
  the CLI shipped in a bundle could not start.
- Outbox locking can no longer lose a queued record or remove another process's lock.
- A caller-supplied `--repo` can no longer carry credentials into a binding.
- Worker: load errors are legible and fail closed. [tp-021]

### Security

- Cleared 11 dev-scope Dependabot advisories (undici, vite) by moving to
  wrangler ^4.161.0 and vite 8.3.8. [wt-021, wt-022]
- `sharp` overridden to ^0.35.5 (librsvg advisory).
- `SECURITY.md` corrected: commits are SSH-signed, and signed commits are not
  yet *required*. Tags are signed from v0.5.0; v0.4.0 is not. It also states the
  SHA-1 limitation and how to verify each layer.

## [0.4.0] — 2026-09-09

Public launch: the survey-plate landing page, the decision-audit panel, and the
live Atrium, with the Event Epistemic Contract (rev 3) behind a live gate.
Released as a cosign-signed bundle. The `v0.4.0` tag is lightweight and unsigned.

[0.5.0]: https://github.com/mazze93/stratum/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/mazze93/stratum/releases/tag/v0.4.0
