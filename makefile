WEB_DIR = ./web
API_DIR = .
DEV_WEB_PORT ?= 5173
DEV_COMPOSE_FILE = docker-compose.dev.yml
DEV_POSTGRES_SERVICE = postgres
DEV_API_SERVICE = new-api
DEV_POSTGRES_DB = new-api
DEV_POSTGRES_USER = root
DEV_SQLITE_PATH ?= one-api.db

# Quality tooling. Kept out of the root module so `go build ./...` stays fast;
# each tool is an independent module built on demand into the ignored bin/ dir.
QUALITY_DIR = tools/quality
QUALITY_BIN = $(CURDIR)/bin/llmjar-lint
CODEMOD_DIR = tools/codemod
CODEMOD_BIN = $(CURDIR)/bin/llmjar-codemod
OFFLINE_ENV ?= GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly
STATICCHECK ?= staticcheck
GREMLINS ?= gremlins
Z3 ?= z3
DEADCODE ?= deadcode

.PHONY: all build-web build-all-web start-api dev dev-api dev-api-rebuild dev-web reset-setup test \
	fmt-check quality-tools lint-go codemod-check staticcheck-check lint verify check check-web formal mutation deadcode test-tools

all: build-all-web start-api

build-web:
	@echo "Building web frontend..."
	@cd $(WEB_DIR) && bun install --frozen-lockfile
	@cd $(WEB_DIR) && DISABLE_ESLINT_PLUGIN='true' VITE_REACT_APP_VERSION=$$(cat ../VERSION) bun run build

build-all-web: build-web

start-api:
	@echo "Starting api dev server..."
	@cd $(API_DIR) && go run main.go &

dev-api:
	@echo "Starting api services (docker)..."
	@docker compose -f $(DEV_COMPOSE_FILE) up -d

dev-api-rebuild:
	@echo "Rebuilding and starting api service (docker)..."
	@docker compose -f $(DEV_COMPOSE_FILE) up -d --build $(DEV_API_SERVICE)

dev-web:
	@echo "Starting web frontend dev server..."
	@echo "Web frontend: http://localhost:$(DEV_WEB_PORT)"
	@cd $(WEB_DIR) && bun install
	@cd $(WEB_DIR) && bun run dev -- --host 0.0.0.0 --port $(DEV_WEB_PORT)

dev: dev-api dev-web

# The main package embeds the ignored web/dist output and is covered after build-web.
test:
	@echo "Testing root Go module..."
	@root_module=$$(GOWORK=off go list -m); \
		root_packages=$$(GOWORK=off go list -e ./... | grep -vxF "$$root_module"); \
		GOWORK=off go test $$root_packages
	@echo "Testing relaykit Go module..."
	@cd relaykit && GOWORK=off go test ./...
	@echo "Testing tokenkit Go module..."
	@cd tokenkit && GOWORK=off go test ./...
	@$(MAKE) --no-print-directory test-tools

# The tooling modules' own tests (analyzer fixtures, codemod rewrites) gate the
# gates: a broken analyzer test must not ship, and nothing else runs them.
# Deliberately not $(OFFLINE_ENV): like the module tests in `test`, this must be
# able to fetch a tooling module's test-only dependencies on a cold cache.
test-tools:
	@echo "Testing quality tooling Go module..."
	@cd $(QUALITY_DIR) && GOWORK=off go test ./...
	@echo "Testing codemod Go module..."
	@cd $(CODEMOD_DIR) && GOWORK=off go test ./...

# Formatting gate for every tracked Go file in every module plus tooling.
fmt-check:
	@echo "Checking gofmt..."
	@files=$$(git ls-files '*.go'); \
	unformatted=$$(gofmt -l $$files); \
	if [ -n "$$unformatted" ]; then \
		echo "gofmt required on:"; echo "$$unformatted"; exit 1; \
	fi
	@echo "gofmt: OK"

quality-tools:
	@echo "Building quality tools..."
	@mkdir -p bin
	@cd $(QUALITY_DIR) && $(OFFLINE_ENV) go build -o $(QUALITY_BIN) .
	@cd $(CODEMOD_DIR) && $(OFFLINE_ENV) go build -o $(CODEMOD_BIN) .

# Custom analyzers: convention rewrites (any, reflect.Pointer, JSON wrappers),
# architecture import boundaries, and relaykit/tokenkit module independence.
# The tooling modules are analyzed too: only modernGo applies there (the other
# three analyzers are host-module/kit-module scoped), so the tools cannot drift
# from the convention they enforce.
lint-go: quality-tools
	@echo "Running custom analyzers: root module"
	@$(OFFLINE_ENV) go vet -vettool=$(QUALITY_BIN) ./...
	@echo "Running custom analyzers: relaykit module"
	@cd relaykit && $(OFFLINE_ENV) go vet -vettool=$(QUALITY_BIN) ./...
	@echo "Running custom analyzers: tokenkit module"
	@cd tokenkit && $(OFFLINE_ENV) go vet -vettool=$(QUALITY_BIN) ./...
	@echo "Running custom analyzers: quality tooling module"
	@cd $(QUALITY_DIR) && $(OFFLINE_ENV) go vet -vettool=$(QUALITY_BIN) ./...
	@echo "Running custom analyzers: codemod module"
	@cd $(CODEMOD_DIR) && $(OFFLINE_ENV) go vet -vettool=$(QUALITY_BIN) ./...

# codemod -check fails the build when a pending rewrite exists, which is what
# keeps the repo-wide migrations (interface{} -> any, reflect.Ptr -> Pointer,
# app-layer encoding/json -> common.*) from regressing. It is the read-only
# counterpart of the analyzer run: the analyzers report per-package, this
# reports the mechanical rewrite that would be applied.
codemod-check: quality-tools
	@echo "Checking for pending codemod rewrites..."
	@$(CODEMOD_BIN) -root . -check

staticcheck-check:
	@command -v $(STATICCHECK) >/dev/null 2>&1 || { \
		echo "staticcheck not installed; run: go install honnef.co/go/tools/cmd/staticcheck@2026.2.2"; exit 1; }
	@echo "Running staticcheck: root module"
	@$(STATICCHECK) ./...
	@echo "Running staticcheck: relaykit module"
	@cd relaykit && GOWORK=off $(STATICCHECK) ./...
	@echo "Running staticcheck: tokenkit module"
	@cd tokenkit && GOWORK=off $(STATICCHECK) ./...

lint: fmt-check lint-go codemod-check staticcheck-check

# Hermetic build gate: no workspace, read-only modules, verified module cache,
# and reproducible build flags for all three Go modules.
verify:
	@for module in . relaykit tokenkit; do \
		echo "Verifying module $$module"; \
		(cd $$module && $(OFFLINE_ENV) go mod verify && \
			$(OFFLINE_ENV) go build -trimpath -buildvcs=false ./...) || exit 1; \
	done
	@echo "verify: OK"

check: lint test

check-web:
	@echo "Typechecking web frontend..."
	@cd $(WEB_DIR) && bun run typecheck
	@echo "Testing web frontend..."
	@cd $(WEB_DIR) && bun run test

# Formal methods: SMT-LIB proofs of quota-safety invariants, checked by z3.
formal:
	@command -v $(Z3) >/dev/null 2>&1 || { echo "z3 not installed (apt-get install z3)"; exit 1; }
	@bash formal/verify.sh

# Mutation testing runs the covered mutants of the tokenkit module. It is slow,
# so it is a manual/nightly gate rather than a pre-commit requirement.
mutation:
	@command -v $(GREMLINS) >/dev/null 2>&1 || { \
		echo "gremlins not installed; run: go install github.com/go-gremlins/gremlins/cmd/gremlins@v0.6.0"; exit 1; }
	@cd tokenkit && GOWORK=off $(GREMLINS) unleash --workers 2 --timeout-coefficient 10 .

# Advisory dead-code report (does not fail); see .agents/rules/quality-gates.md.
deadcode:
	@command -v $(DEADCODE) >/dev/null 2>&1 || { \
		echo "deadcode not installed; run: go install golang.org/x/tools/cmd/deadcode@latest"; exit 1; }
	@echo "Dead code reachable-from-main report:"
	@$(OFFLINE_ENV) $(DEADCODE) -test ./...

reset-setup:
	@echo "Resetting local setup wizard state..."
	@if docker compose -f $(DEV_COMPOSE_FILE) ps --services --status running | grep -qx "$(DEV_POSTGRES_SERVICE)"; then \
		echo "Detected running docker dev PostgreSQL. Removing setup record and root users..."; \
		docker compose -f $(DEV_COMPOSE_FILE) exec -T $(DEV_POSTGRES_SERVICE) \
			psql -U $(DEV_POSTGRES_USER) -d $(DEV_POSTGRES_DB) \
			-c 'DELETE FROM setups;' \
			-c 'DELETE FROM users WHERE role = 100;' \
			-c "DELETE FROM options WHERE key IN ('SelfUseModeEnabled', 'DemoSiteEnabled');"; \
		echo "Restarting docker dev api so setup status is recalculated..."; \
		docker compose -f $(DEV_COMPOSE_FILE) restart $(DEV_API_SERVICE); \
	elif db_path="$${SQLITE_PATH:-$(DEV_SQLITE_PATH)}"; db_path="$${db_path%%\?*}"; [ -f "$$db_path" ]; then \
		db_path="$${SQLITE_PATH:-$(DEV_SQLITE_PATH)}"; \
		db_path="$${db_path%%\?*}"; \
		echo "Detected local SQLite database: $$db_path"; \
		sqlite3 "$$db_path" \
			"DELETE FROM setups; DELETE FROM users WHERE role = 100; DELETE FROM options WHERE key IN ('SelfUseModeEnabled', 'DemoSiteEnabled');"; \
		echo "SQLite setup state reset. Restart the local api process before testing the setup wizard."; \
	else \
		echo "No running docker dev PostgreSQL or local SQLite database found."; \
		echo "Start the dev stack with 'make dev-api', or set SQLITE_PATH/DEV_SQLITE_PATH to your local SQLite database."; \
		exit 1; \
	fi
