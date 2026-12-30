# The desktop app, Argus. Run from this folder or with `make -C app
# <target>`; `make help` lists the targets. Only `scenarios` starts an app: the
# test build, in a window nobody sees.

GO ?= go
# The least share of this module's statements its tests run, in percent. Code
# behind the drive tag is in the test build only and is not counted.
COVER_MIN ?= 90
# The longest one package of tests may run, as in ../Makefile.
TEST_TIMEOUT ?= 20m
# What the tests ran, written again by each run; build/ is ignored.
COVER_PROFILE = ../build/app-cover.out

.PHONY: help check vet cover scenarios bundle bundle-check clean

.DEFAULT_GOAL := help

help: ## list the targets
	@awk -F':.*## ' '/^[a-z-]+:.*## / { printf "  %-12s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

check: vet ## vet, build and test this module; on a Mac the scenarios too
	@$(MAKE) cover
	@if [ "$$(uname -s)" = Darwin ]; then $(GO) test -tags drive ./drive/; fi
	@if [ "$$(uname -s)" = Darwin ]; then $(MAKE) scenarios; fi

vet: ## go vet, and a build for the two processors of a Mac
	$(GO) tool mygo vet
	set -e; for arch in arm64 amd64; do \
		GOOS=darwin GOARCH=$$arch $(GO) vet ./...; \
		GOOS=darwin GOARCH=$$arch $(GO) build ./...; \
	done
	@if [ "$$(uname -s)" = Darwin ]; then echo "$(GO) vet -tags drive ./..."; $(GO) vet -tags drive ./...; \
	else echo "vet of the drive tag: needs a Mac, not run"; fi

cover: ## the tests of this module; fails under COVER_MIN % of statements
	@mkdir -p $(dir $(COVER_PROFILE))
	$(GO) test -timeout $(TEST_TIMEOUT) -coverprofile=$(COVER_PROFILE) ./...
	@$(GO) tool cover -func=$(COVER_PROFILE) | awk -v min=$(COVER_MIN) '\
		/^total:/ { total = $$3 + 0; seen = 1 } \
		END { if (!seen) exit 1; printf "coverage: %.1f %% of statements, at least %s %% wanted\n", total, min; exit total < min }'

scenarios: ## run the window scenarios in a window nobody sees (Mac)
	scripts/scenarios.sh

bundle: ## build and sign build/argus.noindex/Argus.app (VERSION=1.2.0)
	scripts/bundle.sh

bundle-check: ## check the structure of the built app
	scripts/bundle-check.sh

clean: ## remove build/argus.noindex
	rm -rf ../build/argus.noindex
