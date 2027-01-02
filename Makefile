# `make verify` is the gate. CI runs the same targets, so what passes here passes there, apart from
# the other operating systems, CodeQL and the dependency review, which need GitHub.

ACTIONLINT := rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667
GITLEAKS   := ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f
SEMGREP    := semgrep/semgrep@sha256:2408c330d17e5454690bb878ecbe48161ca20dca131c763128f0dc4b01e27d40
ZIZMOR     := ghcr.io/zizmorcore/zizmor:1.34.0@sha256:7f345fd799c6c70a228d2e32e36cd5cf679fd622bc4431bc9cd8a8c02cda27c3

DOCKER := docker run --rm --quiet --volume "$(CURDIR):/src:ro" --workdir /src
STEP    = @scripts/step.sh $@

STATIC := format lint types dead-code docs audit workflows zizmor secrets semgrep
UNIT   := unit mutation

.PHONY: help setup verify verify-static verify-app build $(STATIC) $(UNIT) app package package-test

help: ## Show this help
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "%-14s %s\n", $$1, $$2 }' Makefile

setup: ## Install the dependencies, and the hook that runs verify before a push
	npm ci
	npx --no-install install-electron --no # npm runs no install scripts here
	git config core.hooksPath .githooks

verify: ## The gate: everything below. Run it before a push
	@scripts/verified.sh $(MAKE) --no-print-directory --keep-going -j4 verify-static verify-app
	@echo "make verify: PASS"

verify-static: $(STATIC) $(UNIT) ## What does not depend on the operating system
verify-app: app package-test ## The running app and the packaged app, on this computer

format: ## Prettier
	$(STEP) npm run format:check
lint: ## ESLint, with the rules that hold the app's protections in place
	$(STEP) npm run lint
types: ## TypeScript
	$(STEP) npm run typecheck
dead-code: ## Unused files, exports and dependencies
	$(STEP) npx --no-install knip
docs: ## Markdown
	$(STEP) npx --no-install markdownlint-cli2
audit: ## Origin, known vulnerabilities and registry signatures of the dependencies
	$(STEP) sh -c 'node scripts/check-lockfile.ts && npm audit && scripts/audit-signatures.sh'
workflows: ## actionlint
	$(STEP) $(DOCKER) $(ACTIONLINT)
zizmor: ## Security of the workflows
	$(STEP) $(DOCKER) $(ZIZMOR) --offline --no-progress .
secrets: ## Secrets, in the history and in what is not committed yet
	$(STEP) sh -c '$(DOCKER) $(GITLEAKS) git --redact --verbose /src && git ls-files -z --cached --others --exclude-standard | xargs -0 cat | docker run --rm --quiet -i $(GITLEAKS) stdin --redact --verbose'
semgrep: ## Static analysis for security
	$(STEP) $(DOCKER) $(SEMGREP) semgrep scan --error --metrics=off --disable-version-check \
	  --config=p/javascript --config=p/typescript --config=p/electron-desktop-app \
	  --config=p/security-audit --config=p/secrets --config=p/owasp-top-ten .

unit: ## Unit tests, with a coverage limit for each file
	$(STEP) npm test
mutation: ## Whether the unit tests notice when the code is changed
	$(STEP) npx --no-install stryker run

build:
	$(STEP) npm run build
app: build ## The running app
	$(STEP) npx --no-install playwright test --project=app
package: build ## Unsigned packages for this computer
	$(STEP) npm run package:built
package-test: package ## The packaged app and its fuses
	$(STEP) npx --no-install playwright test --project=package --output=build/package-results
