# Demo Flaky Service (fixture)

This tiny zero-dependency service is the repository the Night Shift agents watch in the demo.
It is **intentionally flaky**; do not copy it as production code.

Two realistic flaky-test patterns are planted here:

1. **Order-dependent shared state** — `tests/cache.test.mjs` relies on the module-level
   `profileCache` singleton being empty, so it passes or fails depending on the shuffled test order.
2. **Timezone-dependent date logic** — `src/date-label.js` formats a UTC instant with local
   timezone getters, so `2026-12-17T23:30Z` becomes `2026-12-18` in `Pacific/Kiritimati` (UTC+14).

`run-tests.mjs` is a small test harness: pass `--seed <n>` to shuffle the test order and set `TZ`
to change the timezone. It prints one JSON report to stdout and exits non-zero when a test fails.

The agents do not edit the copy under `fixtures/demo-repo`. At runtime `ensureTargetRepo` copies
this folder into `.nightshift/target` (a separate git repo) so the hackathon repo stays clean.
