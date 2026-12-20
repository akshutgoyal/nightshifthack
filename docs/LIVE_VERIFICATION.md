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
| SonarQube | **local mock HTTP quality-gate endpoint only**; SonarQube Cloud org/project does not exist yet (`sonarcloud.io` public org search for `akshutgoyal` returned 0 organizations) |
| Tests / lint | 80/80 tests pass; SonarJS recommended lint 0 issues; CI green on GitHub Actions (Node 22) |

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

All three were reviewed, independently tested (`npm test`: 80/80) and committed with "built with Tirion" messages. A subsequent refactor (`4226447`) cleared all SonarJS recommended-rule lint findings.

## 4. Short timed shift smoke test (live model + real Tirion)

Command (temporary dirs + local mock gate, 0.03h window = 108s):

```bash
NIGHTSHIFT_RUNS_DIR=/tmp/... NIGHTSHIFT_TARGET_DIR=/tmp/... \
SONAR_HOST_URL="http://127.0.0.1:45680" SONAR_TOKEN="test-token" \
node src/cli.js shift --hours 0.03 --interval-minutes 5 --new
```

Observed: `shift.started` mode `openai-compatible:deepseek/deepseek-v4.1-flash`; cycle-001 ran with the live model + real Tirion and merged (`349b59774eb1...`) after verification + gate OK; fixed the fixture target so only one cycle was needed; shift completed on its deadline and wrote `morning-report.md` **and** `morning-report.html` (9,379 bytes) including the SonarQube Cloud snapshot panel and timeline. This confirms the unattended shift loop and both report formats work live end to end (the official run must still be a full 6+ hours against the real SonarQube Cloud gate).

## What is still external / not done

1. **SonarQube Cloud account + project import** for `akshutgoyal/nightshifthack` (org `akshutgoyal`, project key `akshutgoyal_nightshifthack`) and a user token in `.env` + GitHub secret `SONAR_TOKEN`; then confirm the quality gate passes on `main` (CI workflow is ready and already green with scan steps skipped).
2. **Real 6-hour shift with the real gate green:** `npm run nightshift:6h` (the live model + Tirion are already working; once `SONAR_TOKEN` is set, cycles merge after the gate and the shift writes `runs/<date>/shift-*/nightshift.log`, `events.jsonl`, `morning-report.md`, `morning-report.html`). Commit the shift folder.
3. **Demo video** (≤ 3:00) per [DEMO.md](DEMO.md) showing Tirion, agents at work, 6h log, dashboard + pull-the-plug with the real SonarQube gate.
4. **WeMakeDevs registration + submission** with repo URL, SonarQube project URL, video, feedback form on Tirion & Omega, and (bonus) X/LinkedIn post links; star `future-agi/omega` for the bonus draw; optional `MORNING_REPORT_WEBHOOK_URL` for the morning-report bonus.

`npm run preflight` currently reports the two ❌ items above (SonarQube gate, 6-hour live run) and passes the rest.
