# Live verification log

Date: **2026-12-17** (hacking day 1; submissions close Dec 23, 11:59 PM IST).

This page records what was verified **live on this machine** (real Omega live model + real Tirion) and what still requires external accounts the machine does not have (SonarQube Cloud project/token, 6-hour window, demo video, WeMakeDevs registration).

## Environment

| Component | Version / state |
| --- | --- |
| Node.js | v26.15.0 (project requires >= 22.18) |
| Omega packages | `@future-agi/omega-core`, `omega-sdk`, `omega-memory` 1.5.0 (from npm) |
| Omega CLI | 1.5.0 (installed globally) |
| Tirion CLI | 0.5.0.983 (`/home/akshut/.local/bin/tirion`) |
| Omega live model | `openai-compatible:deepseek/deepseek-v4.1-flash` via a custom OpenAI-compatible endpoint (`OMEGA_LIVE_BASE_URL`, key in local `.env`, not committed) |
| Tirion provider | custom `ccgoat` OpenAI-compatible Provider profile (`~/.tirion/config/user-settings.toml`), credential stored in Tirion's protected store; `tirion auth status` shows `ccgoat ✓ ok` |
| SonarQube | **SonarQube Cloud** org `akshutgoyal`, project `akshutgoyal_nightshifthack` imported 2026-12-20; token in `.env` + GitHub secret; CI scan + quality gate green; gate OK, 0 issues, 95.9% coverage, ratings A/A/A |
| Tests / lint | 83/83 tests pass; SonarJS recommended lint 0 issues; CI green on GitHub Actions (Node 22) |

## 1. Live cycle end to end (real model + real Tirion)

Command (temporary `runs`/`target` dirs, local mock gate on `127.0.0.1`):

```bash
OMEGA_LIVE_MODEL="openai-compatible:deepseek/deepseek-v4.1-flash" \
OMEGA_LIVE_BASE_URL="<endpoint>" OMEGA_LIVE_API_KEY="<key from local .env>" \
SONAR_HOST_URL="http://127.0.0.1:45679" SONAR_TOKEN="test-token" \
NIGHTSHIFT_RUNS_DIR=/tmp/... NIGHTSHIFT_TARGET_DIR=/tmp/... \
node src/cli.js cycle
```

Observed (all in `nightshift.log` / `events.jsonl`):

- 3 probe rounds on the flaky fixture: round 1 (seed 17, UTC) 5 passed; round 2 (seed 41, Pacific/Kiritimati) 3 passed / 2 failed (`cache: starts empty`, `date: labels a UTC instant with its UTC calendar date`); round 3 (seed 65, America/Los_Angeles) 5 passed.
- **Scout** (live model) called `record_triage` with the correct flaky/alwaysFailing/stable classification and a useful repair brief; triage validated by the tool.
- **Fixer** (live model) called `tirion_fix`; **real Tirion** ran headlessly in the target repo and finished in **44.7 s** (exit 0). Tirion changed `src/date-label.js` to UTC getters and wrapped the cache test's write/assert in `try/finally` with `profileCache.clear()` — a better fix than the stub's, verified by the real test suite.
- `verify_fix`: 3 fresh verification rounds (seeds 106/131/156; UTC / Pacific/Kiritimati / America/New_York) all 5 tests passed.
- `check_sonar_gate`: returned `OK` from the local mock endpoint.
- **Finalize guard:** merged the branch into target `main` (`--no-ff`) with commit `58adf5f6f323de5df00d11f2bae48765e0912941`; saved `fix.patch`, `triage.json`, `tirion-prompt.txt`, `tirion.json`, `verify.json`, `gate.json`, `outcome.json`, `checkpoint.json`, `nightshift.log`, `events.jsonl`.

## 2. Live pull-the-plug test (real model + real Tirion)

Command (temporary dirs + local mock gate):

```bash
NIGHTSHIFT_RUNS_DIR=/tmp/... NIGHTSHIFT_TARGET_DIR=/tmp/... \
SONAR_HOST_URL="http://127.0.0.1:45679" SONAR_TOKEN="test-token" \
npm run demo:crash -- --live
```

Observed:

- The cycle ran probes + live Scout, then entered the Fixer step and hung at `tirion_fix`.
- Driver sent **SIGKILL**; saved checkpoint showed `superstep 4, completed [input, probe_1, probe_2, probe_3, scout], next [fixer]` (step 6 of 8).
- Restart with `NIGHTSHIFT_RUN_DIR=<runDir> node src/cli.js resume` resumed at the checkpoint; **probe rounds logged: 3** (not 6), **Scout triage calls: 1** (not 2), `workflow.resumed events: 1`; real Tirion fixed the repo and the cycle merged (`3a10e0002cc8...`) after the gate check.
- Driver verdict: `PASS: the cycle resumed from its last saved step without repeating completed work`.

## 3. Features built by real Tirion sessions

| Session | Feature | Prompt / result | Commit |
| --- | --- | --- | --- |
| `sess_784e61ddf30b543a` | One-page HTML morning report dashboard (+ `buildMorningReportData`, escaping, tests) | [01](tirion-sessions/01-html-morning-report.md) | `0a5325b` |
| `sess_ff349a2eb28b2d32` | SonarQube Cloud project snapshot in Markdown + HTML reports (+ fail-soft measures client, tests) | [02](tirion-sessions/02-sonar-snapshot.md) | `2eb9ffa` |
| `sess_6af4029ae006e9ce` | Optional PR mode: push verified branch + `gh pr create` after gate OK, rollback on failure, report "Needs you" PR checklist (+ tests) | [03](tirion-sessions/03-pr-mode.md) | `b7cb4c5` |

All three were reviewed, independently tested and committed with "built with Tirion" messages. A subsequent refactor (`4226447`) cleared all SonarJS recommended-rule lint findings.

## 4. Short timed shift smoke test (live model + real Tirion)

Command (temporary dirs + local mock gate, 0.03h window = 108s):

```bash
NIGHTSHIFT_RUNS_DIR=/tmp/... NIGHTSHIFT_TARGET_DIR=/tmp/... \
SONAR_HOST_URL="http://127.0.0.1:45680" SONAR_TOKEN="test-token" \
node src/cli.js shift --hours 0.03 --interval-minutes 5 --new
```

Observed: `shift.started` mode `openai-compatible:deepseek/deepseek-v4.1-flash`; cycle-001 ran with the live model + real Tirion and merged (`349b59774eb1...`) after verification + gate OK; fixed the fixture target so only one cycle was needed; shift completed on its deadline and wrote `morning-report.md` **and** `morning-report.html` (9,379 bytes) including the SonarQube Cloud snapshot panel and timeline. This confirms the unattended shift loop and both report formats work live end to end (the official run must still be a full 6+ hours against the real SonarQube Cloud gate).

## 5. SonarQube Cloud connected + security hardening (2026-12-20)

- Organization `akshutgoyal` and project `akshutgoyal_nightshifthack` created and imported into SonarQube Cloud (EU region); Automatic Analysis disabled in favour of CI-based analysis via `.github/workflows/ci.yml` + `sonar-project.properties`.
- `SONAR_TOKEN` stored in local `.env` (gitignored) and as GitHub Actions secret; CI scan + quality-gate action run green.
- First CI scan exposed issues that were fixed in commits `89038b3` and `66e9f35`:
  - `javascript:S2871` sort-comparator bugs in `src/tools.js`, `src/morning-report.js`, test.
  - `jssecurity:S8707` path-injection findings: added `src/safe-path.js` path confinement, removed CLI path flags (paths now env-only: `NIGHTSHIFT_RUNS_DIR`, `NIGHTSHIFT_TARGET_DIR`, `NIGHTSHIFT_RUN_DIR`), stopped trusting paths read from JSON state, derive/scan run & active shift directories, added `test/safe-path.test.mjs`.
  - CI hardening: pinned all GitHub Actions to full commit SHAs, `npm ci --ignore-scripts`, added `workflow_dispatch`.
- Result: **Quality gate OK on `main`; 0 bugs, 0 vulnerabilities, 0 code smells; coverage 95.9%; maintainability/reliability/security ratings 1.0 (A)**. `npm run preflight` shows SonarQube ✅.
- Model switch for the overnight run: Command Code API credits ran out (`insufficient credits`) and Gemini free tier allows only 20 requests/day per model, so local `.env` now uses OpenRouter `deepseek/deepseek-v4.1-flash-1214` (cheap paid model, tools supported, ~$0.034/M input) with Tirion's stored `openrouter` profile on the same model. A live cycle with this setup merged against the real SonarQube gate (`8051e3c3`).
- **6-hour shift started 2026-12-20 23:36 IST** (`runs/2026-12-20/shift-173650/`, ends 05:06 IST 2026-12-21). Cycle 1 merged after the real gate returned OK (`b266803d`); wrapper auto-commits and pushes the run log when it finishes.

## 6. Cloud 6-hour run on GitHub Actions

Because the laptop cannot stay on overnight, the 6-hour shift runs on GitHub Actions: `.github/workflows/nightshift-6h.yml` (manual `workflow_dispatch`) runs two consecutive jobs (`first-half` 3h timeout + commit/push partial log; `second-half` resumes the same shift for the remaining ~3h, generates the morning reports and commits/pushes the full `runs/` log). Secrets `OPENROUTER_API_KEY` and `SONAR_TOKEN` are GitHub Actions secrets; Tirion is installed on the runner and configured with an env-credential `openrouter` provider profile (`deepseek/deepseek-v4.1-flash-1214`).

- **Attempt 1 (run `50659947683`, dispatched 2026-12-20 17:58 UTC):** `first-half` succeeded (12 cycles over 3h: cycle-001 merged after real gate OK, cycles 2–12 `nothing_to_do`) and pushed the partial log (`da9ec3d`). `second-half` checked out the workflow's dispatch SHA (not latest `main`), so it did not see the partial log, started a fresh 6h shift and was cancelled by its 4h job timeout before committing. Partial log folder removed.
- **Fix (`8e585e6`):** both jobs checkout `ref: main`; `second-half` explicitly runs `git fetch origin main && git checkout -B main origin/main` before resuming.
- **Attempt 2 (run `50748185689`, dispatched 2026-12-21 12:35 IST):** expected to resume at ~15:35 IST and complete the 6-hour shift around **18:40 IST on 2026-12-21**, pushing the complete log + morning reports to `main`.

## What is still external / not done

1. **Wait for the GitHub Actions 6-hour workflow (run `50748185689`) to finish** (~18:40 IST, 2026-12-21; check https://github.com/akshutgoyal/nightshifthack/actions/workflows/nightshift-6h.yml). It pushes `runs/<date>/shift-*/` (log, events, per-cycle artifacts, `morning-report.md`, `morning-report.html`). Then `git pull` locally and run `npm run preflight` — it should be READY, and confirm the pushed run-log commit + CI on GitHub.
2. **Demo video** (≤ 3:00) per [DEMO.md](DEMO.md): Tirion building (docs/tirion-sessions + git log), SonarQube gate passing, live agents at work, 6h log, HTML morning report dashboard, live pull-the-plug test (`npm run demo:crash -- --live`).
3. **WeMakeDevs registration + submission** before Dec 23, 11:59 PM IST: repo URL, SonarQube project link (`https://sonarcloud.io/project/overview?id=akshutgoyal_nightshifthack`), demo video, feedback form on Tirion & Omega, and (bonus) X/LinkedIn post links; star `future-agi/omega` for the bonus draw; optional `MORNING_REPORT_WEBHOOK_URL` for the morning-report bonus.
