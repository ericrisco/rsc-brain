#!/usr/bin/env bash
# Evidence gate: lint, types, build, tests, the web in a real browser, dependency audit. Exits non-zero on
# the first failure.
# In CI only the tests of functions run, in a few minutes: no database, no browser, no release from end to end.
# Everything else runs here, on the machine of whoever opens the pull request, against a real PostgreSQL: the one in
# RSC_BRAIN_PG_URL, or a throwaway local cluster when the server binaries are installed.
set -euo pipefail
cd "$(dirname "$0")/.."
# What could not run on this machine, said again in the last lines: a pass must not read as if it had.
not_run=()
if [ -z "${RSC_BRAIN_PG_URL:-}" ] && [ -z "${CI:-}" ] && command -v postgres >/dev/null 2>&1; then
  eval "$(bash scripts/pg-test.sh env)"
fi
echo "▸ lint";      npx --no-install biome check .
echo "▸ typecheck (server, web, browser tests)"
npx --no-install tsc --noEmit
npx --no-install tsc --noEmit -p web/tsconfig.json
npx --no-install tsc --noEmit -p tsconfig.browser.json
echo "▸ build (server and web)"; npm run --silent build >/dev/null
if [ -n "${RSC_BRAIN_PG_URL:-}" ]; then echo "▸ test (with PostgreSQL)"; else echo "▸ test (no PostgreSQL: those tests are skipped)"; fi
if [ -z "${RSC_BRAIN_PG_URL:-}" ]; then not_run+=("the tests that need PostgreSQL: there is none here"); fi
if [ "${RSC_BRAIN_INSTALL_TESTS:-}" != 1 ]; then not_run+=("the installation in real containers (npm run test:install)"); fi
node --test --test-reporter=dot 'test/**/*.test.ts'
if [ -n "${CI:-}" ]; then
  # A sandbox with no network says so with RSC_VERIFY_OFFLINE=1. Without it, an audit that cannot ask npm fails.
  if [ "${RSC_VERIFY_OFFLINE:-}" = 1 ]; then
    echo "▸ audit NOT run: RSC_VERIFY_OFFLINE=1. GitHub's CI runs it."
  else
    echo "▸ audit";   npm audit --omit=dev --audit-level=high
  fi
  echo "✓ verify passed: functions only. The database, the web in a browser and publishing are tested with scripts/verify.sh outside CI"
  exit 0
fi
echo "▸ publishing a version (a made-up GitHub)"; bash test/deploy/publish.sh
echo "▸ web (Playwright + axe, against the fixture API)"
rm -f test-results/measures.txt test-results/not-run.txt
# What the timing tests measured (the graph, CA5 and CA6), printed pass or fail, so a run's log keeps them.
web_status=0
npx --no-install playwright test -c playwright.config.ts --reporter=dot || web_status=$?
if [ -f test-results/measures.txt ]; then sed 's/^/  measured: /' test-results/measures.txt; fi
if [ "$web_status" -ne 0 ]; then exit "$web_status"; fi
# A spec that skipped itself for lack of something (a graphics card) leaves a line saying what was not looked at.
if [ -f test-results/not-run.txt ]; then
  while IFS= read -r line; do not_run+=("$line"); done < <(sort -u test-results/not-run.txt)
fi
# The end-to-end tests need a PostgreSQL that answers; a result that did not run is reported as skipped.
pg_reachable() {
  node -e 'const pg=require("pg");const c=new pg.Client({connectionString:process.env.RSC_BRAIN_PG_URL,connectionTimeoutMillis:3000});c.connect().then(()=>c.end()).then(()=>process.exit(0),()=>process.exit(1))' 2>/dev/null
}
if [ -z "${RSC_BRAIN_PG_URL:-}" ]; then
  echo "▸ e2e skipped: RSC_BRAIN_PG_URL is not set and no local PostgreSQL was found"
  not_run+=("the end-to-end tests: there is no PostgreSQL here")
elif ! pg_reachable; then
  echo "▸ e2e skipped: PostgreSQL at RSC_BRAIN_PG_URL does not answer"
  not_run+=("the end-to-end tests: PostgreSQL does not answer")
else
  echo "▸ e2e (with PostgreSQL)"
  rm -f test-results/ca1.txt
  e2e_status=0
  npx --no-install playwright test -c playwright.e2e.config.ts --reporter=dot || e2e_status=$?
  # CA1's count of actions and time, printed pass or fail.
  if [ -f test-results/ca1.txt ]; then sed 's/^/  measured: /' test-results/ca1.txt; fi
  if [ "$e2e_status" -ne 0 ]; then exit "$e2e_status"; fi
fi
echo "▸ audit";     npm audit --omit=dev --audit-level=high
if [ "${#not_run[@]}" -gt 0 ]; then
  echo "✓ what ran passed, but verify is NOT complete. Not run on this machine:"
  printf '  ✗ NOT RUN: %s\n' "${not_run[@]}"
else
  echo "✓ verify passed"
fi
