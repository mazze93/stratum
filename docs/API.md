# Stratum HTTP API

The wire contract every ingress client writes against. Each statement below cites
the source line that makes it true, re-read at `0c3336f` (main, 2027-01-02). When the
source and this page disagree, the source wins and this page is the bug.
`scripts/api-citations.mjs` pins each `path:line` citation to a digest of the lines
it names (`docs/API.citations.json`), and `npm test` fails when those lines change,
so a citation cannot drift silently. On a failure, re-read the cited lines, move the
citation or fix the statement, then re-pin with `node scripts/api-citations.mjs --write`.

The Worker (`worker/src/index.ts`) is a thin Hono adapter. Correctness lives in one
Durable Object per log (`worker/src/do.ts`), which runs every contract guard in
`core/` before anything persists.

## Base and log ids

- Every log route is `/api/logs/{logId}/…`. The id is in the **path**
  (`worker/src/index.ts:54-62`).
- A log id matches `^[a-z0-9][a-z0-9-]{0,63}$` (`worker/src/auth.ts:9`). Anything
  else is `400 {"error":"invalid log id"}` before auth runs (`worker/src/index.ts:56`).

## Auth

- Header: `Authorization: Bearer <token>`, exact prefix `Bearer ` with one space
  (`worker/src/auth.ts:16-18`). The token is the Worker secret `STRATUM_TOKEN`
  (`worker/src/env.ts:8-9`). There is one token; it gates every private read and
  every write. A narrower, per-writer token does not exist yet.
- Comparison is digest-to-digest, so it leaks no timing signal
  (`worker/src/auth.ts:19-29`).
- Visibility (`worker/src/auth.ts:1-7, 32-36`):

| Log | Read | Write |
|---|---|---|
| `demo` | public | token |
| `playground-*` | public | public (capped) |
| anything else | token | token |

- Any non-GET request counts as a write (`worker/src/index.ts:58`). A refused
  check is `401 {"error":"unauthorized"}` (`worker/src/index.ts:60`).

## Endpoints

| Method and path | Returns | Source |
|---|---|---|
| `GET /api/health` | `{"ok":true,"service":"stratum","version":"0.5.0"}` | `worker/src/index.ts:28-30` |
| `POST /api/playground` | `201 {"log":"playground-xxxxxxxx","events":N}`; unauthenticated callers are rate-gated (5 per IP per hour, 200 per day) and get `429` with `Retry-After` | `worker/src/index.ts:36-52`, `worker/src/gate-policy.ts:7-8` |
| `GET /api/logs/{logId}/projection[?epoch=N]` | the Tessera projection; `N` is an integer `>= -1`, omitted means head; a bad `N` is `400` | `worker/src/index.ts:64-74` |
| `GET /api/logs/{logId}/events` | every event record, in append order | `worker/src/index.ts:76-78` |
| `GET /api/logs/{logId}/events/{eventId}` | `{record, status, authority, under_review, evidence_refs, revision_chain}`, or `404 {"error":"unknown event"}` | `worker/src/index.ts:85-91`, `worker/src/do.ts:43-50, 148-160` |
| `GET /api/logs/{logId}/head` | `{events, head, head_digest}`, the content address of the log at its head (tp-009) | `worker/src/index.ts:80-83`, `worker/src/do.ts:192-196` |
| `POST /api/logs/{logId}/events` | append one event; see below | `worker/src/index.ts:93-103` |
| `POST /api/logs/{logId}/seed` | seed an **empty** log from an array of records; always needs the token, even on a playground; `201` seeded, `200` already non-empty (no change) | `worker/src/index.ts:105-121`, `worker/src/do.ts:162-180` |

## Outbound: the head anchor (ADR-004)

The Worker also makes **outbound** calls, never on a request path. A Cron Trigger
(`*/15 * * * *`, `worker/wrangler.jsonc`) runs `runAnchors` in
`worker/src/anchor.ts` through the `scheduled` handler in `worker/src/index.ts`.

- For each id in the `ANCHOR_LOGS` var (default `demo`): `GET
  {CHECKMATE_URL}/api/hub/ledger-anchors?ledger=stratum:<logId>`, then `POST
  {CHECKMATE_URL}/api/hub/ledger-anchor` with `{ledger, rows, head, prevHead?}`,
  where `rows` and `head` are this log's `/head` `events` and `head_digest`, and
  `prevHead` is the stored chain value at the hub's last anchored row
  (`StratumLogDO.anchorPoint`).
- Auth: `CF-Access-Client-Id` / `CF-Access-Client-Secret` from the Worker secrets
  `CHECKMATE_CLIENT_ID` / `CHECKMATE_CLIENT_SECRET`. While either is unset, nothing
  is sent and the tick logs `not-configured`.
- `CHECKMATE_URL` must be a bare `https://` origin (default
  `https://checkmate.mazzeleczzare.com`); loopback `http://` is accepted for local
  smoke only. Ids over 56 characters and `playground-*` ids refuse the whole config.
- 8 s timeout per request, no retries inside a tick. Redirects are never followed
  (`redirect: "manual"`), so the service-token secret cannot travel with one; a 3xx
  is `hub-error:<status>`. A `200` counts only when the body is the hub's
  `{"ok":true,…}`; anything else is `hub-malformed`.
- One JSON log line per log: `{"event":"stratum.anchor","log","ledger","local","hub",…}`,
  where `local` is `first` · `extends` · `hub-ahead` · `forked` · `empty` ·
  `load-failed` · `unknown`, and `hub` is `anchored` · `unchanged` · `refused:<kind>`
  (with `incident`) · `not-sent` · `transport` · `hub-error:<status>` ·
  `hub-malformed` · `error`. `local` is the label of record. Credentials never
  appear in it.
- An empty log is checked against the hub too: with no hub anchor it logs
  `empty`; with one, it logs `hub-ahead` (a complete truncation) and posts
  nothing, since the hub refuses `rows: 0`.

## Appending an event

```
POST /api/logs/{logId}/events
Authorization: Bearer <token>
Content-Type: application/json

<one event record>
```

### Responses

| Status | Body | When | Source |
|---|---|---|---|
| `201` | `{ok:true, event, seq, head, head_digest}` | appended | `worker/src/index.ts:102`, `worker/src/do.ts:120-128` |
| `400` | `{error}` | body is not JSON, or the record fails to parse | `worker/src/index.ts:95-99`, `worker/src/do.ts:132` |
| `401` | `{error:"unauthorized"}` | token missing or wrong for this log | `worker/src/index.ts:60` |
| `409` | `{error}` | a contract guard refused it, **including a duplicate id** | `worker/src/do.ts:133-135`, `core/src/log.ts:49-51` |
| `413` | `{error}` | the log is at its 5000-event cap | `worker/src/do.ts:33, 117-119`, `worker/src/index.ts:25-26` |
| `500` | `{error, kind:"load_failure"}` | the stored log itself fails the contract on load; the message says why | `worker/src/errors.ts:12-23`, `worker/src/index.ts:125` |
| `500` | `{error:"internal error", kind:"internal"}` | anything else | `worker/src/errors.ts:20-22` |

`409` covers both a duplicate id and every other guard refusal. A client that
retries an append and gets `409` cannot tell from the status alone whether its
first attempt landed. Read `GET …/events/{id}` and compare the stored record
with the one you sent: equal means it already landed; different, or `404`,
means a real refusal.

### The record

Snake case, parsed by `recordToEvent` (`core/src/serialize.ts:209-261`). The
Python oracle (`reference/tessera_projection.py`) defines the semantics; the
TypeScript port must match it byte for byte on the golden trace.

| Key | Required | Type and rule | Source |
|---|---|---|---|
| `id` | yes | non-empty string, unique in the log | `core/src/serialize.ts:214-216`, `core/src/log.ts:49-51` |
| `type` | yes | one of the ten types below | `core/src/serialize.ts:217`, `core/src/log.ts:52-54` |
| `agent_id` | yes | string (who wrote it) | `core/src/serialize.ts:218` |
| `schema_version` | yes | `1` or `2`, **per event**; anything else is refused | `core/src/contract.ts:118`, `core/src/serialize.ts:219-222` |
| `birth_status` | yes, **on every event** | one of the eight statuses; markers conventionally use `asserted` | `core/src/serialize.ts:223-225` |
| `claim` | no (defaults to `{}`) | an object; prose goes in `claim.narrative`; never authoritative | `core/src/serialize.ts:226-229` |
| `evidence` | yes | an array (may be empty) of evidence entries | `core/src/serialize.ts:232-233` |
| `targets` | yes | an array of event ids (strings) | `core/src/serialize.ts:234-237` |
| `is_trust_root` | yes | boolean | `core/src/serialize.ts:238-240` |
| `timestamp` | no | string or null; metadata, ignored by every projection path | `core/src/serialize.ts:241-244` |

Unknown top-level keys and unknown evidence keys are dropped, not refused. Only
a `binding` object is parsed strictly (`core/src/serialize.ts:111-115, 117-187`).

**Types** (`core/src/contract.ts:59-75`): originating `decision`, `foreclosure`;
evidence-scoped `invalidation`; markers `verification`, `supersession`,
`contradiction`, `ratification`, `rejection`, `dispute`, `trust_root_revoked`.

**Statuses** (`core/src/contract.ts:14-23`): `asserted`, `pending_evidence`, `validated`,
`contradicted`, `superseded`, `ratified`, `disputed`, `rejected`.

### Evidence entries

```json
{ "kind": "test_exit", "ref": "npm test", "checked_at": null, "signer": null, "binding": { … } }
```

- `kind` and `ref` are any strings; there is no kind enum on the wire
  (`core/src/serialize.ts:192-193`).
- `checked_at` and `signer` are string or null (`core/src/serialize.ts:194-201`).
- `binding` is allowed only when `schema_version` is 2 (`core/src/serialize.ts:202-205`).

### What counts as checked: v1 against v2

This is the line that decides whether a client strengthens the contract or
launders prose into the verified tier.

- **v1:** evidence counts when `checked_at` is not null (`core/src/contract.ts:146`). That
  is a typed timestamp. The server enforces that one is present, never that a
  check happened (tp-007 forecloses guards re-running checks).
- **v2:** `checked_at` and `signer` are metadata (`core/src/contract.ts:134-141`). Evidence
  counts only when it carries a well-formed `reproducible_check` binding
  (`core/src/contract.ts:148-155`): the command, the full git commit it ran against, the
  expected exit code, and optional input and output digests
  (`core/src/serialize.ts:122-169`). A `signed_attestation` parses but does not count until
  the authority registry exists.

A binding is still the writer's statement, but it is a re-checkable one:
`scripts/recheck-bindings.py` re-runs it at the pinned commit. Write
verifications as v2 with a binding. `stratum verify <id> --run "<cmd>"` does
exactly that (`cli/bin/stratum.mjs:261-282`, binding in `cli/lib/ingress.mjs:388-428`).

### Guards (409)

Run at the one door, in `core/src/log.ts`:

- **Originating** (`decision`, `foreclosure`; `core/src/log.ts:70-93`): birth status is
  `asserted`, `pending_evidence` or `ratified`; `ratified` needs
  `is_trust_root: true`; a v2 `ratified` birth is refused until the authority
  registry exists; at most one target.
- **Invalidation** (`core/src/log.ts:95-102`): birth `asserted` or `pending_evidence`;
  exactly one target, which names an evidence ref.
- **Markers** (`core/src/log.ts:104-157`): exactly one target; the transition from the
  target's current status must be legal (`core/src/contract.ts:43-52`):

| From | To |
|---|---|
| `asserted` | `ratified`, `disputed` |
| `pending_evidence` | `validated`, `rejected`, `disputed` |
| `validated` | `contradicted`, `superseded` |
| `contradicted` | `ratified` |
| `ratified` | `contradicted` |
| `disputed` | `validated`, `rejected` |
| `superseded`, `rejected` | (terminal) |

- **I1** (`core/src/log.ts:114-127`): a transition to `validated` needs checked evidence
  on the verification itself (v1), or bound evidence (v2).
- **v2 authority acts** (`core/src/log.ts:128-134`): a v2 `ratification` or
  `trust_root_revoked` is refused until the registry exists. Ratify with v1.
- **Quorum** (`core/src/log.ts:135-151`): `ratified → contradicted` only through
  `trust_root_revoked`, carrying at least two distinct checked `policy_authority`
  signers.
- **Chain depth** (`core/src/log.ts:152-156`): supersession or contradiction is refused past
  depth 8.

So a fact you want verified must be born `pending_evidence`. Nothing reaches
`validated` from `asserted`.

## Reading back: the projection

`GET …/projection` returns (`core/src/projection.ts:21-48`):

```
{ epoch,
  authoritative: { recent_decisions: [{id, authority, status, revision_chain, narrative}],
                   foreclosed_options: [{id, authority, status, active, narrative}] },
  narrative_only: { current_goal, next_action, warnings } }
```

Authority (`core/src/projection.ts:50-57`): `authoritative_provisional` while under review
or pending; `authoritative_axiomatic` when ratified; `authoritative_verified` when
validated; `narrative` otherwise. The projection has no slot for `hard_stops` or
`open_questions`.

## Client rules that follow from the source

1. Use a deterministic `id`, so a retry re-sends the same id and can never create
   a second event. Resolve a `409` on retry by reading the event back.
2. Never send prose anywhere but `claim.narrative`.
3. Never type a v1 `checked_at`. Verify with a v2 `reproducible_check` binding
   produced by the code that ran the check.
4. Ratify with v1 and only on a human's own act.
5. Never send a bearer token over plain http (the CLI refuses it,
   `cli/bin/stratum.mjs:108-117`).
6. Never probe a production log with writes; use a `playground-*` log.

The ingress module that implements these rules is `cli/lib/ingress.mjs`, reached
from the shell as `stratum emit`.
