# ICAIC Contest Resolver: static site, no build step. These targets wrap the npm scripts.

PORT ?= 3000
SEED ?= 2026

.PHONY: help start test synthetic

help: ## List the targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

start: ## Serve the site locally (PORT=3000)
	PORT=$(PORT) node server.js

test: ## Run the test suite
	node --test test/*.test.js

synthetic: ## Regenerate the synthetic rehearsal data (SEED=2026)
	node scripts/generate-synthetic.js $(SEED)
