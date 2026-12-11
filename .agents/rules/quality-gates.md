# Quality Gates

Tool-first verification for this repository. A change is not complete until the
gate below that matches it has been run locally and its output observed. Tools
and tests decide; prose review only covers what no tool can decide.

Nothing in this file authorizes actions against production. Never deploy,
restart, migrate, or modify the production installation (`/opt/llmjar`, systemd
units, production database/Redis); deployment is a human owner decision that
follows `docs/marketplace/PRODUCTION.md`.

## Commands (run from the repository root)

| Command | What it proves | Cost |
| --- | --- | --- |
| `make fmt-check` | every tracked `.go` file is gofmt-formatted (root, `relaykit`, `tokenkit`, `marketplace`, `e2e`, `tools`) | seconds |
| `make lint` | gofmt + custom Go analyzers on all three modules (`make lint-go`) + pinned staticcheck policy (`make staticcheck-check`) | < 1 min |
| `make test` | Go tests for the root module, `relaykit`, and `tokenkit` | minutes |
| `make check` | `make lint` + `make test`; the default gate for Go changes | minutes |
| `make verify` | `go mod verify` plus `-trimpath -buildvcs=false` builds of all three modules with `GOWORK=off`; proves hermetic, reproducible builds | < 1 min |
| `make formal` | Z3 SMT proofs under `formal/` for quota-safety invariants (`apt-get install z3`) | seconds |
| `make mutation` | gremlins mutation score for `tokenkit`; manual/nightly, too slow for per-commit | minutes |
| `make deadcode` | advisory `deadcode -test` report (unused reachable-from-main code) | minutes |
| `make check-web` | frontend typecheck + vitest | minutes |

The make targets export `GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly` so nested
modules build from the local module cache without workspace coupling. A
development machine needs the Go toolchain on `PATH`; `staticcheck`, `deadcode`,
`gremlins`, and `z3` are only required for the targets that use them (the
Makefile names the install command in each error message).

## Which gate applies

- **Go backend change:** `make check`, plus the touched packages' tests while
  iterating (`go test -count=1 ./pkg/...`).
- **`relaykit/` or `tokenkit/` change:** `make check`; the module-independence
  analyzer fails if a person re-introduces a dependency on the root module.
  Also run `GOWORK=off go build ./...` inside the module.
- **Relay/protocol shape:** `make check` plus a golden or property test that
  pins the wire shape; add the case to the existing converter test file.
- **Billing code:** read `.agents/rules/billing.md` in full first, then
  `make check`. Changes that can affect database behavior additionally require
  the three-database matrix from `AGENTS.md`; if MySQL/PostgreSQL instances are
  unavailable, report the blocker instead of claiming compatibility.
- **Frontend:** `make check-web`; run `bun run i18n:sync` from `web/` when locale
  keys change.
- **CI/quality tooling change:** run the exact commands the workflow runs
  locally before adding or changing a gate; an unverified gate is not added.

## Ratchet rules

- `staticcheck.conf` may exclude debt checks, but every exclusion stays listed
  explicitly in that file. Do not add a new exclusion, and never weaken a gate
  at a call site; fixing debt means deleting its exclusion so the gate ratchets
  down over time.
- Do not use find-and-replace for repo-wide edits. Add a rewrite to
  `tools/codemod` (go/ast based, `-check` mode for CI) and run it; this is how
  `interface{}` -> `any`, `reflect.Ptr` -> `reflect.Pointer`, and app-layer
  `encoding/json` -> `common.*` were migrated.
- A custom analyzer false positive is fixed in the analyzer with a test case,
  not by deleting the check at the call site.
- Dead code is deleted only after a call-site audit that includes tests,
  `plugins/`, `e2e/`, `marketplace/`, and other modules; exported APIs are not
  removed on the strength of one tool's report alone.
- New tests follow the test-quality rules in `AGENTS.md`: protect observable
  behavior/contracts, prefer property, golden, differential, and model tests
  over unit tests of private helpers, and keep fixtures deterministic.

## Known debt (tracked, do not regress)

- `staticcheck.conf` excludes the current debt buckets (see the file for the
  exact codes); new code is checked against everything else, including `U1000`
  unused-symbol detection and `S1031`.
- `layerGuard` grandfathers exactly nine pre-existing dependency inversions
  (for example `relay/helper -> service`); they are listed as tracked debt in
  `tools/quality/analyzers/layer.go`. Every other edge is enforced, and a new
  edge is reported even for a package that appears in the exemption list.
- `deadcode -test ./...` reports exported API candidates reachable only from
  tests or unused by the binary; export surfaces used by plugins or downstream
  consumers are kept deliberately. `make lint`'s `U1000` check covers
  unexported dead code.
- The frontend `knip` report lists unused exports and one duplicate export, and
  `oxlint` has pre-existing errors; neither is CI-gated yet. Fixing them is a
  separate cleanup, not a reason to skip `make check-web`.
- Mutation-testing baseline for `tokenkit` (manual gate, not CI): efficacy
  66.06%, mutant coverage 80.10% (`make mutation`). Treat a drop as a regression
  in test strength.
