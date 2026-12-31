# Argus: build and quality gates. `make help` lists the targets.
#
# `make check` runs every fast gate: gofmt, Prettier on the JavaScript and the
# CSS (`make format` writes what both ask for), go vet and a build of the server
# (darwin, linux, windows),
# a type check of the JavaScript (TypeScript, installed once by `make
# devtools`), `make lint` (ESLint and golangci-lint with the limits on
# complexity, length and comments, against what is recorded), the tests with the race detector and their coverage; of the
# desktop app (app/, without its scenarios) go vet, a build for darwin and the
# same coverage gate; a parse of the browser checks (Node) and the privacy check of the working tree
# (skipped, saying so, while AGENT_MONITOR_PRIVATE_THEME and
# AGENT_MONITOR_FORBIDDEN_TERMS are unset; an optional, git-ignored
# local.mk in this folder may set them, see docs/BUILDING.md). The PR
# previews tests make temporary git repositories, so git must be installed
# (they are skipped without it). A `make check` that passes on a clean checkout
# records the commit (scripts/checked.sh); a release needs that record. The slower checks (browser, times,
# acceptance, scan) are separate targets, see docs/BUILDING.md.

GO ?= go
NODE ?= node
# The least share of statements the tests run, in percent: all packages of
# this module against all its tests. app/Makefile has the same gate for app/.
COVER_MIN ?= 90
# The longest one package of tests may run; go test stops it after 10 minutes
# of its own, too soon for a busy machine.
TEST_TIMEOUT ?= 20m
# What the tests ran, written again by each run; build/ is ignored.
COVER_PROFILE = build/cover.out
# What ran of the pages' scripts, written again by each `make browser-cover`.
JS_COVER = build/jscover
# The formatter of the JavaScript and the CSS, installed by `make devtools`;
# its settings are in .prettierrc.json and .prettierignore.
PRETTIER = devtools/node_modules/prettier/bin/prettier.cjs
PRETTIER_FILES = "**/*.{js,mjs,css}"
# The linter of the JavaScript, installed by `make devtools`, which also builds
# the one of the Go code at the version devtools/tools.mod pins.
ESLINT = devtools/node_modules/eslint/bin/eslint.js

# The two inputs of the privacy check on this machine, so that every
# `make check` here runs it: an optional local.mk beside this file, ignored
# by git, holding only the two paths (scripts/privacy-check.sh refuses
# anything else in it, and a local.mk git would publish):
#   AGENT_MONITOR_PRIVATE_THEME = /path/to/private/theme-pack
#   AGENT_MONITOR_FORBIDDEN_TERMS = /path/to/forbidden-terms.txt
# Its values win over the environment's; the command line wins over both.
-include local.mk
export AGENT_MONITOR_PRIVATE_THEME AGENT_MONITOR_FORBIDDEN_TERMS
TERMS ?= $(AGENT_MONITOR_FORBIDDEN_TERMS)

.PHONY: help all check check-begin fmt format vet cross test cover devtools types lint lint-prune lint-suppress privacy install-hooks security-precommit security security-trivy security-trivy-weekly security-opengrep build install-app clean browser-check browser-parse check-times freshness acceptance scan browser-cover browser-cover-join

.DEFAULT_GOAL := all

help: ## list the targets
	@awk -F':.*## ' '/^[a-z-]+:.*## /{printf "  make %-18s %s\n", $$1, $$2}' $(MAKEFILE_LIST)
	@echo "  variables: AREA=name[,name] (browser-check, browser-cover), THEME=dark|light (browser-cover),"
	@echo "             COVER_MIN=percent (cover, browser-cover), COVER_IN=\"folder ...\" (browser-cover-join),"
	@echo "             TERMS=file (scan), RULE=name (lint-suppress), TEST_TIMEOUT=20m (test, cover), GO, NODE"

all: check build ## check and build

check: check-begin ## the fast gates: format, vet, builds, types, lint, tests with coverage, scripts, privacy
	@GO="$(GO)" NODE="$(NODE)" COVER_MIN="$(COVER_MIN)" TEST_TIMEOUT="$(TEST_TIMEOUT)" sh scripts/check-parallel.sh
	@sh scripts/checked.sh end

# Notes the commit before the gates run: `make check` records it for
# app/scripts/release.sh only if it was clean then and is at the end.
check-begin:
	@sh scripts/checked.sh begin

fmt: ## gofmt and Prettier must have nothing to change
	@out="$$(gofmt -l .)"; \
	if [ -n "$$out" ]; then echo "gofmt needed on:"; echo "$$out"; exit 1; fi; \
	echo "gofmt: clean"
	@test -f $(PRETTIER) || { echo "make fmt: Prettier is not installed: run make devtools"; exit 2; }
	@$(NODE) $(PRETTIER) --check --log-level warn $(PRETTIER_FILES) || { echo "prettier: make format writes these files"; exit 1; }
	@echo "prettier: clean"

format: ## write what fmt asks for (make devtools first)
	@test -f $(PRETTIER) || { echo "make format: Prettier is not installed: run make devtools"; exit 2; }
	gofmt -w .
	$(NODE) $(PRETTIER) --write --log-level warn $(PRETTIER_FILES)

vet: ## go vet for darwin, linux and windows
	GOOS=darwin $(GO) vet ./...
	GOOS=linux $(GO) vet ./...
	GOOS=windows $(GO) vet ./...

# Without cgo, as scripts/build.sh ships it; several packages at once write no
# binary.
cross: ## build the server for darwin, linux and windows
	CGO_ENABLED=0 GOOS=darwin $(GO) build ./...
	CGO_ENABLED=0 GOOS=linux $(GO) build ./...
	CGO_ENABLED=0 GOOS=windows $(GO) build ./...

test: ## go test with the race detector
	AGENT_MONITOR_NEED_NODE=1 $(GO) test -race -count=1 -timeout $(TEST_TIMEOUT) ./...

cover: ## the tests of `test`; fails under COVER_MIN % of statements
	@mkdir -p $(dir $(COVER_PROFILE))
	AGENT_MONITOR_NEED_NODE=1 $(GO) test -race -count=1 -timeout $(TEST_TIMEOUT) -coverpkg=./... -coverprofile=$(COVER_PROFILE) ./...
	@$(GO) tool cover -func=$(COVER_PROFILE) | awk -v min=$(COVER_MIN) '\
		/^total:/ { total = $$3 + 0; seen = 1 } \
		END { if (!seen) exit 1; printf "coverage: %.1f %% of statements, at least %s %% wanted\n", total, min; exit total < min }'

# The browser checks are not run here, only read, so that a slip in one is
# found before it is next run.
browser-parse: ## every browser check script parses (Node)
	@bad=0; for f in test/browser/*.mjs test/browser/lib/*.mjs; do $(NODE) --check "$$f" || bad=1; done; \
	if [ $$bad != 0 ]; then exit 1; fi; echo "browser checks: all parse"

# TypeScript, Prettier, ESLint and golangci-lint, at the versions devtools/
# pins. They are tools of this checkout: nothing of them is served, embedded or
# shipped.
devtools: ## install the development tools from their lock files (npm, Go)
	npm ci --prefix devtools --ignore-scripts --no-audit --no-fund
	$(GO) tool -modfile=devtools/tools.mod -n golangci-lint >/dev/null

types: ## TypeScript checks the JSDoc types of the JavaScript (make devtools first)
	@test -f devtools/node_modules/typescript/bin/tsc || { \
		echo "make types: TypeScript is not installed: run make devtools"; exit 2; }
	$(NODE) devtools/types.mjs

# A finding beyond the record fails, and so does a recorded one that is gone
# (devtools/lint.mjs).
lint: ## ESLint and golangci-lint against what is recorded (make devtools first)
	@test -f $(ESLINT) || { echo "make lint: ESLint is not installed: run make devtools"; exit 2; }
	@GO="$(GO)" $(NODE) devtools/lint.mjs

lint-prune: ## take what is no longer found out of the records of make lint
	@test -f $(ESLINT) || { echo "make lint-prune: ESLint is not installed: run make devtools"; exit 2; }
	@GO="$(GO)" $(NODE) devtools/lint.mjs --prune

lint-suppress: ## record anew what ESLint finds of one rule (RULE=name), for code that moved
	@test -n "$(RULE)" || { echo "make lint-suppress: name the rule, as in RULE=complexity"; exit 2; }
	@test -f $(ESLINT) || { echo "make lint-suppress: ESLint is not installed: run make devtools"; exit 2; }
	@$(NODE) devtools/lint.mjs '--suppress=$(RULE)'

# Nothing of a private theme pack and no forbidden term in the working
# tree; the inputs come from the environment or local.mk (see the script).
privacy: ## no private theme pack content or forbidden term in the tree
	./scripts/privacy-check.sh

# Secret scanning (gitleaks), dependency vulnerabilities (trivy), and Go/JS
# static analysis (opengrep). See scripts/security-check.sh --help.
SECURITY_STRICT ?= 1
SECURITY_STRICT_FLAG = $(if $(filter 0,$(SECURITY_STRICT)),,--strict)

install-hooks: ## point git at .githooks/ for pre-commit checks
	git config core.hooksPath .githooks

security-precommit: ## fast staged secret scan (gitleaks protect --staged)
	./scripts/security-check.sh --precommit $(SECURITY_STRICT_FLAG)

security: ## full security check (gitleaks, trivy, opengrep)
	./scripts/security-check.sh --full $(SECURITY_STRICT_FLAG)

security-trivy: ## fixable HIGH/CRITICAL scan on go.mod and app/go.mod
	./scripts/security-check.sh --trivy $(SECURITY_STRICT_FLAG)

security-trivy-weekly: ## weekly full trivy scan (updates DB, all severities)
	./scripts/security-check.sh --trivy-weekly $(SECURITY_STRICT_FLAG)

security-opengrep: ## tuned Error-level Go/JS opengrep rules
	./scripts/security-check.sh --opengrep $(SECURITY_STRICT_FLAG)

build: ## build bin/agent-monitor (GOOS, GOARCH and VERSION are honoured)
	./scripts/build.sh

# Builds the macOS app from this checkout and puts it in ~/Applications; needs
# only Go and the Xcode command line tools, no Homebrew. APP_DIR installs into
# another folder (to try it); VERSION goes to the app's bundle script.
install-app: ## build Argus.app and install it to ~/Applications (APP_DIR=folder, VERSION)
	APP_DIR="$(APP_DIR)" VERSION="$(VERSION)" sh ./scripts/install-app.sh

clean: ## remove bin/
	rm -rf bin

# Every headless browser check, dark and light (see test/browser/README.md);
# AREA runs only some of them: make browser-check AREA=containers
browser-check: ## all browser checks, dark and light (AREA=name for one area; Node 22+, Chrome, git)
	$(NODE) test/browser/run.mjs $(if $(AREA),--area $(AREA))

# The lines of web/**/*.js that the browser checks and the unit tests run
# (test/browser/README.md, "Coverage of the pages' scripts"). The checks are
# those of browser-check, under the same limit on heavy runs, and it takes as
# long; THEME=dark runs one appearance. A failed check fails it, after the table.
# The join has a recipe line of its own: make runs a line holding $(MAKE) even
# under -n, so the checks must not share it.
browser-cover: ## browser checks and unit tests measured; fails under COVER_MIN % of lines (long)
	rm -rf $(JS_COVER)
	JS_COVERAGE="$(abspath $(JS_COVER))/browser" $(NODE) test/browser/run.mjs $(if $(AREA),--area $(AREA)) $(if $(THEME),--theme $(THEME)) || { mkdir -p $(JS_COVER) && touch $(JS_COVER)/checks-failed; }
	@$(MAKE) --no-print-directory browser-cover-join COVER_MIN=$(COVER_MIN)
	@if [ -e $(JS_COVER)/checks-failed ]; then echo "browser-cover: a browser check failed"; exit 1; fi

# The unit tests (test/unit and web/*_test.go, which runs the scripts in Node)
# and the table, joined with what is in build/jscover and in the folders of
# runs made with JS_COVERAGE=folder, of the same commit.
browser-cover-join: ## the table and gate of browser-cover from earlier runs (COVER_IN="folder ...")
	rm -rf $(JS_COVER)/unit
	NODE_V8_COVERAGE="$(abspath $(JS_COVER))/unit" $(NODE) --test test/unit
	NODE_V8_COVERAGE="$(abspath $(JS_COVER))/unit" AGENT_MONITOR_NEED_NODE=1 $(GO) test -count=1 ./web/
	$(NODE) devtools/jscover.mjs --stamp $(JS_COVER)/unit
	$(NODE) devtools/jscover.mjs --min $(COVER_MIN) $(JS_COVER) $(COVER_IN)

# Every gate and browser check three times, each with TZ set to a time zone
# in which it is 03:00, 12:00 or 22:30 now (scripts/at-times.sh).
check-times: ## check and browser-check at 03:00, 12:00 and 22:30 local time
	./scripts/at-times.sh 03:00 12:00 22:30 -- $(MAKE) check browser-check

FRESHNESS_OUT ?= build/evidence/freshness.txt

freshness: ## change-to-event and change-to-screen delay; fails over a 100 ms median
	@mkdir -p $(dir $(FRESHNESS_OUT))
	AGENT_MONITOR_FRESHNESS_COMMIT="$$(git describe --always --dirty --abbrev=12)" AGENT_MONITOR_FRESHNESS=$(abspath $(FRESHNESS_OUT)) $(GO) test ./cmd/agent-monitor/ -run 'TestFreshnessMedian' -count=1 -v
	@cat $(FRESHNESS_OUT) $(FRESHNESS_OUT).home
	$(NODE) test/browser/live.mjs --strict

acceptance: ## idle CPU and no outbound connection of a running binary
	./scripts/acceptance-check.sh

scan: ## forbidden-terms scan of the tree and the history (TERMS=file)
	@if [ -z "$(TERMS)" ]; then echo "make scan: give TERMS=<file outside the repository> or set AGENT_MONITOR_FORBIDDEN_TERMS"; exit 2; fi
	./scripts/scan-forbidden.sh "$(TERMS)"
