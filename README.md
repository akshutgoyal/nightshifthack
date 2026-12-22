# Night Shift — Flaky Test Hunter

> Built for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) (Dec 17–23, 2026): a small team of AI agents that hunts flaky tests overnight while you sleep.

A two-agent crew on [Omega](https://github.com/future-agi/omega) watches a repository's test suite, finds tests that pass or fail depending on test order or timezone, hands the repair to [Tirion](https://www.tirioncode.com/) (Sonar's coding agent), re-verifies the fix across fresh probe rounds, and lands the change only when the SonarQube quality gate says **OK**.

- **Scout** — triages probe rounds and classifies every test as flaky / always failing / stable. Its triage is validated against the raw probe data by the `record_triage` tool.
- **Fixer** — hands the flaky-test report to Tirion via `tirion --prompt`, then asks for fresh verification and the SonarQube gate. It cannot merge or open a PR itself.
- **Finalize guard** — a deterministic tool outside the agents' control that acts only when verification passed **and** the SonarQube quality gate status is `OK`: by default it merges the fix branch into `main`; with `NIGHTSHIFT_OPEN_PR=1` it pushes the branch and opens a GitHub pull request for human review instead. Anything else discards the branch and leaves `main` untouched (fail-closed).

Also included: durable checkpointing on disk (Omega `AgentWorkflowRunner` + atomic checkpoint file), timestamped `runs/` logs, pull-the-plug crash recovery, a long unattended shift mode, a Markdown + one-page HTML morning report (with optional SonarQube Cloud snapshot and optional Slack/Discord delivery), and a `preflight` readiness checker.

## AI tools used besides Tirion

- **Omega (Future AGI)** — agent runtime for the Scout and Fixer agents (`@future-agi/omega-core`, `omega-sdk`, `omega-memory`).
- **DeepSeek V4.1 Flash via OpenRouter** — live LLM backing the Omega agents at runtime (`OMEGA_LIVE_MODEL=openrouter:deepseek/deepseek-v4.1-flash-1214`; any Omega-supported provider can be substituted).
- **OpenCode** — AI coding assistant used during development for the repository scaffold, workflow/harness code, tests, docs and CI setup, and for recording the screen demo.
- **Tirion (Sonar)** — required hackathon tool; the only tool that edits target-repo code during a cycle, and the tool used for three documented feature sessions that built the HTML morning-report dashboard, SonarQube Cloud snapshot, and PR mode (`docs/tirion-sessions/`).
- The keyless scripted model (`src/scripted.js`, `fixtures/demo-tirion.mjs`) is a deterministic offline test/dry-run stub, not an AI service; the 6-hour run and demo video use the real live model, real Tirion, and the real SonarQube gate.

![Morning report dashboard](docs/assets/morning-report-dashboard.png)

_Example one-page HTML dashboard rendered from the local live verification run (real Omega model + real Tirion, local mock quality gate; a real shift fills the same layout with the SonarQube snapshot and 6-hour timeline)._

## Architecture

```
              ┌────────────────────── one cycle (durable Omega workflow) ───────────────────────┐
              │                                                                                 │
  run_test_round                                                                              │
  (seed + TZ) │  probe_1 … probe_N      scout (agent)       fixer (agent)                     │
  ────────────▶│  test suite rounds ──▶  classify probes ──▶  tirion_fix ──▶ verify_fix ──▶    │
              │                          record_triage      (Tirion edits)  fresh rounds       │
              │                                                        ──▶ check_sonar_gate ──▶ finalize (guard)
              └─────────────────────────────────────────────────────────────────────────────────┘
                                  │ every superstep                         │ verify OK && gate OK only
                                  ▼                                         ▼
                      runs/.../checkpoint.json (atomic)          merge to main  or  push + open PR (NIGHTSHIFT_OPEN_PR=1)
                      runs/.../nightshift.log + events.jsonl     otherwise discard branch; main unchanged
```

Omega writes a checkpoint after every superstep and awaits it before the next step starts. Kill the process at any point and re-run the same command: completed probes, Scout triage and finished steps are **not** re-run; work continues from the next step.

## One cycle, step by step

1. **Probe** (`probe_1..N`) — runs the target repo's test harness `N` times with seeded test order and different timezones (default: seeds 17 / 41 / 65 and TZ `UTC` / `Pacific/Kiritimati` / `America/Los_Angeles`) to surface order-dependent and timezone-dependent flakes.
2. **Scout (agent)** — classifies every test as `flaky`, `alwaysFailing`, or `stable` and calls `record_triage`. The tool rejects any classification that does not match the raw probe data and tells the agent the expected lists.
3. **Fixer (agent)** — calls `tirion_fix`, which creates a fix branch and runs real Tirion headlessly (`tirion --cd <target> --mode build --prompt ...`). If Tirion succeeds it calls `verify_fix` (fresh seeds/timezones; all tests must pass every round), then `check_sonar_gate` (SonarQube Web API `/api/qualitygates/project_status`).
4. **Finalize (deterministic guard)** — on `verify.ok` **and** gate status `OK`, it either merges the branch into `main` (`--no-ff`) or, in PR mode, pushes the branch and opens a pull request (saving `fix.patch`, `outcome.json`, PR URL). Otherwise it discards the branch, restores clean `main`, and records the honest reason (`fix_failed`, `verify_failed`, `blocked_by_quality_gate`, `pr_failed`, …).
5. **Repeat** — during a shift the loop starts a new cycle every `NIGHTSHIFT_INTERVAL_MINUTES` until `hours` elapse. If no flakes are present, a cycle ends as `nothing_to_do`.

By default the target repo is `.nightshift/target`, a clean git repo created from `fixtures/demo-repo` (a tiny service with two intentionally flaky tests: an order-dependent shared cache test and a timezone-dependent date label). Point `NIGHTSHIFT_TARGET_DIR` at a dedicated clone of another repo to hunt real flakes there; `npm run demo:reset` restores the demo fixture.

## Quickstart

**Prerequisites:** Node.js >= 22.18 (see `.nvmrc`), npm, git, and [Tirion](https://www.tirioncode.com/) installed (`curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh` or the desktop app). The Omega CLI is optional (`npm i -g @future-agi/omega`); the project uses the SDK packages from npm.

```bash
npm install
cp .env.example .env
```

Then connect the three external pieces (details in [.env.example](.env.example)):

1. **Omega model** — set `OMEGA_LIVE_MODEL` and that vendor's API key in `.env`, e.g. `OMEGA_LIVE_MODEL=google:gemini-3.5-flash` + `GEMINI_API_KEY=...` (or `groq:openai/gpt-oss-120b`, `openrouter:qwen/qwen3-coder`, `openai:gpt-4o-mini`, `anthropic:claude-sonnet-4-6`, `deepseek:deepseek-chat`, or an OpenAI-compatible endpoint via `openai-compatible:<model>` + `OMEGA_LIVE_BASE_URL` + `OMEGA_LIVE_API_KEY`).
2. **Tirion** — run `tirion auth login` (API key, ChatGPT or GitHub Copilot) or `tirion auth set <provider>`, then confirm `tirion doctor` is happy. Custom OpenAI-compatible providers can be declared as a Provider profile (see [docs/TIRION_PROMPT.md](docs/TIRION_PROMPT.md)).
3. **SonarQube Cloud** — import the public GitHub repo into SonarCloud, create a token, and set `SONAR_TOKEN` (plus `SONAR_PROJECT_KEY` if you changed it in `sonar-project.properties`) in `.env` and as the GitHub Actions secret `SONAR_TOKEN`.

Sanity checks (keyless, no credentials needed):

```bash
npm test                  # 83 unit + integration tests, keyless
npm run demo:crash        # keyless pull-the-plug dry run
```

Readiness check and real runs:

```bash
npm run preflight         # checks live model, Tirion auth, SonarQube gate, GitHub remote, real 6h shift log
npm run cycle             # one real cycle: probe → scout → Tirion fix → verify → gate → merge (or PR)
npm run nightshift:6h     # unattended 6-hour shift (cycles every 15 min), auto-resumes after crashes, writes the morning report
npm run report            # print/write the latest morning report (Markdown + HTML)
npm run status            # JSON: active shift, unfinished checkpoint, model/token status
npm run demo:reset        # recreate .nightshift/target from fixtures/demo-repo
```

### Keyless dry run vs real run

With `OMEGA_LIVE_MODEL` unset (or `--keyless`), the agents use a scripted model (`src/scripted.js`) and `npm run demo:crash` substitutes `fixtures/demo-tirion.mjs`, a clearly labelled demo stub that applies the two fixture fixes without Tirion. This is only for tests and offline dry runs; the log and morning report label it **keyless scripted dry run**. For the hackathon, use the real setup (live model + `tirion auth` + `SONAR_TOKEN`) for the 6-hour run and demo video.

### Pull-the-plug test

```bash
npm run demo:crash            # dry run: keyless model + stub, gate blocked without SONAR_TOKEN
npm run demo:crash -- --live  # real recording: real model, real Tirion, real SonarQube gate
```

The script starts a cycle, hangs at `tirion_fix` after `probe_1..3` and `scout` have checkpointed, sends `SIGKILL`, prints the saved checkpoint (`next [fixer]`, step 6 of 8), then restarts with `resume` (`NIGHTSHIFT_RUN_DIR` is set by the script). Afterwards it reads `events.jsonl` and asserts probe rounds were logged exactly `N` times and Scout ran once — proving completed work was not repeated. You can also do it manually: kill a running `npm run cycle` / `npm run nightshift:6h` process, then run the same command again — an unfinished cycle or active shift is detected and resumed from its checkpoint.

## The 6-hour shift and morning report

`npm run nightshift:6h` (or `node src/cli.js shift --hours 6 --interval-minutes 15 --new`) runs cycles until the deadline, appending every step with an ISO-8601 timestamp to `runs/<date>/shift-<time>/nightshift.log` and `events.jsonl`. Shift state and the active-shift marker are written up front, so stopping the process and running `npm run nightshift:6h` again resumes the same shift, finishes any interrupted cycle from its checkpoint, and keeps the original deadline.

At the end of the shift it writes `runs/<date>/shift-<time>/morning-report.md` **and** a self-contained `morning-report.html` dashboard (inline CSS, no external assets), and posts the Markdown to `MORNING_REPORT_WEBHOOK_URL` if set (Slack `text` + Discord `content`). The report includes:

- what happened while you slept: probe rounds, cycles, flaky tests found, Tirion fixes, verification, gate statuses, merged fixes, opened PRs, quiet cycles
- **SonarQube Cloud snapshot** (when `SONAR_TOKEN` is configured; best-effort and never blocks report generation): quality gate, bugs, vulnerabilities, code smells, coverage, duplication, lines of code, ratings
- an honest **What went wrong** section (blocked fixes, failed cycles, interruptions, dry-run notice)
- a UTC **Timeline** of key moments (detection, Tirion, verification, gate, merge/PR, checkpoint resume)
- **Needs you** checklist: blocked fixes, failed cycles, and pull requests waiting for review

Commit the shift directory under `runs/` for the hackathon submission (it is the run-log deliverable).

### Optional PR mode

Set `NIGHTSHIFT_OPEN_PR=1` (with `NIGHTSHIFT_TARGET_DIR` pointing at a dedicated clone that has an `origin` remote and `gh auth status` authenticated) to open a pull request for human review after verification + gate pass instead of merging locally. The PR URL is saved in `outcome.json`, logged (`git.pr.opened`), shown in the timeline, and listed under **Needs you** in the morning report. If origin/gh/push fails, the cycle ends as `pr_failed`, the branch is discarded and `main` is untouched; failed verification or a non-OK gate can never open a PR. See [docs/tirion-sessions/03-pr-mode.md](docs/tirion-sessions/03-pr-mode.md).

### Preflight readiness check

`npm run preflight` (or `node src/cli.js preflight`) prints a ✅/⚠️/❌ checklist and exits non-zero until every required item passes:

- Node.js >= 22.18 and the three `@future-agi/omega-*` packages
- live model configuration (`OMEGA_LIVE_MODEL` + required vendor key/base URL)
- runnable Tirion binary with at least one authenticated provider
- SonarQube quality gate reachable and **OK** for the configured project
- target repo status (warning until initialized), a public GitHub `origin` remote
- a **completed live-model shift of at least 6 hours** under `runs/` (the hackathon run-log requirement)

## Guardrails

- **Fail-closed finalize:** the deterministic `finalize_cycle` tool checks `verify.json.ok === true` and `gate.json.status === "OK"` itself; an agent cannot merge or open a PR by prompting differently. The Sonar check treats a missing `SONAR_TOKEN`, HTTP/network/JSON/schema errors as `blocked`.
- **PR mode fails closed too:** missing `origin`, empty diff, failed push or `gh pr create` failure returns `pr_failed` after discarding the branch; the remote branch is deleted best-effort if PR creation fails.
- **Triage validated against probe data:** `record_triage` recomputes the classification and rejects mismatches, so a model cannot invent or hide flaky tests.
- **Tirion is the only code editor:** Fixer's only code path is `tirion_fix`, which runs Tirion headlessly on a fresh branch with a retry cap (`NIGHTSHIFT_MAX_FIX_ATTEMPTS`). If Tirion changes nothing, verification fails and the fix is discarded.
- **Crash-safe state:** checkpoints and state files are written atomically (temp file + rename); tool steps are idempotent so replaying an in-flight step after a crash is safe.
- **Path confinement:** CLI path flags are intentionally not accepted; run/target paths come from env config and are canonicalized/confined with `src/safe-path.js` (`realpathSync` + prefix checks), and persisted JSON state is never trusted for filesystem paths. This cleared all SonarQube `jssecurity:S8707` findings.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `OMEGA_LIVE_MODEL` | unset (keyless scripted) | Omega `<vendor>:<model>` string for live agents |
| `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `DEEPSEEK_API_KEY` | unset | Key for the chosen provider |
| `OMEGA_LIVE_BASE_URL` / `OMEGA_LIVE_API_KEY` | unset | OpenAI-compatible endpoint (Ollama/LM Studio/vLLM/hosted gateway) |
| `TIRION_BIN` | `tirion` | Headless Tirion binary the agents invoke |
| `TIRION_TIMEOUT_SECONDS` | `900` | `--timeout` passed to Tirion |
| `NIGHTSHIFT_TARGET_DIR` | `<repo>/.nightshift/target` | Target repo the agents watch (use a dedicated clone for PR mode) |
| `NIGHTSHIFT_RUNS_DIR` | `<repo>/runs` | Where logs/reports are written |
| `NIGHTSHIFT_RUN_DIR` | unset | Specific cycle/shift run directory for `cycle`, `resume` or `report` (must be inside `NIGHTSHIFT_RUNS_DIR`) |
| `NIGHTSHIFT_PROBE_ROUNDS` | `3` | Probe rounds per cycle (2–8) |
| `NIGHTSHIFT_MAX_FIX_ATTEMPTS` | `2` | Tirion attempts allowed per cycle |
| `NIGHTSHIFT_HOURS` | `6` | Default shift length |
| `NIGHTSHIFT_INTERVAL_MINUTES` | `15` | Minutes between cycle starts |
| `NIGHTSHIFT_OPEN_PR` | `0` | `1` = push verified branch + open a PR with `gh` after gate OK instead of local merge |
| `GH_BIN` | `gh` | `gh` binary used in PR mode |
| `SONAR_HOST_URL` | `https://sonarcloud.io` | SonarQube host |
| `SONAR_PROJECT_KEY` | `akshutgoyal_nightshifthack` | Project key queried for the quality gate + snapshot |
| `SONAR_TOKEN` | unset (blocks merges) | SonarQube user token for the gate API + snapshot |
| `MORNING_REPORT_WEBHOOK_URL` | unset | Optional Slack/Discord webhook |
| `NIGHTSHIFT_KEYLESS` | `0` | `1` forces the scripted model |

CLI flags override the matching config per command (`--probe-rounds`, `--hours`, `--interval-minutes`, `--new`, `--fresh`, `--keyless`, `--post`). Paths are configured only through environment variables (`NIGHTSHIFT_RUNS_DIR`, `NIGHTSHIFT_TARGET_DIR`, `NIGHTSHIFT_RUN_DIR`) and are confined to safe directories. See `node src/cli.js help`.

## How Tirion and SonarQube work together

- **Tirion** is invoked for every code change via `tirion --prompt` in build mode (`src/tirion.js`): `--cd <target> --mode build --access workspace --prompt <fix brief> --format text --prompt-permission-mode allow-and-record --timeout <seconds>` (no `--allow-network`). The prompt and Tirion's output are saved per cycle (`tirion-prompt.txt`, `tirion.json`).
- **Tirion also built this repo:** features were implemented with real headless Tirion sessions (prompts, responses, session ids and verified commits in [docs/tirion-sessions/](docs/tirion-sessions/)): the HTML morning report dashboard, the SonarQube Cloud snapshot, and optional PR mode.
- **SonarQube Cloud** analyses the repo via `.github/workflows/ci.yml` (tests + coverage + scan + quality gate) using `sonar-project.properties`. The agents call the Web API quality gate endpoint, write `gate.json`, and a non-OK status discards the fix branch. The morning report also pulls a best-effort project snapshot (measures API). Nothing is merged or opened as a PR until the gate is green — the hackathon's **"Best"** integration tier.
- The default `SONAR_PROJECT_KEY` is this repo's SonarCloud project (`akshutgoyal_nightshifthack`). If you point `NIGHTSHIFT_TARGET_DIR` at a different repo, set `SONAR_PROJECT_KEY`/`SONAR_TOKEN` to that repo's SonarQube project.

## Repo layout

```
nightshifthack/
├── src/
│   ├── cli.js            # cycle | resume | shift | report | status | preflight | demo-reset
│   ├── workflow.js       # Omega workflow graph, checkpoint saver, resume/discovery
│   ├── tools.js          # run_test_round, record_triage, tirion_fix, verify_fix,
│   │                     #   check_sonar_gate, finalize_cycle (fail-closed guard, merge or PR)
│   ├── agents.js         # Scout + Fixer agent specs and instructions
│   ├── scripted.js       # keyless scripted turns for tests/dry runs
│   ├── model.js          # liveOrScripted model factory (24-call cap)
│   ├── tirion.js         # headless `tirion --prompt` runner
│   ├── sonar.js          # quality gate + project snapshot Web API client (fail-soft snapshot)
│   ├── git-target.js     # target repo setup, fix branches, guarded merge, PR mode
│   ├── test-runner.js    # runs target test harness with seed + TZ
│   ├── flake-detector.js # pure flake classification
│   ├── rounds.js         # numbered JSON artifact reader
│   ├── logger.js         # timestamped nightshift.log + events.jsonl
│   ├── storage.js        # atomic JSON + JSONL helpers
│   ├── morning-report.js # Markdown + HTML dashboard, Sonar snapshot, webhook delivery
│   ├── shift.js          # unattended shift loop, resume, report
│   ├── preflight.js      # submission readiness checks
│   └── config.js         # env + CLI configuration and probe schedules
├── scripts/demo-crash.mjs  # pull-the-plug SIGKILL + resume proof
├── fixtures/
│   ├── demo-repo/        # intentionally flaky fixture repo (order + timezone bugs)
│   └── demo-tirion.mjs   # keyless demo stub for tests/dry runs (NOT real Tirion)
├── test/                 # node:test suites (83 tests, keyless)
├── runs/                 # run logs, checkpoints, artifacts, morning reports
├── docs/
│   ├── HACKATHON.md      # event rules, prizes, scorecard, submission checklist
│   ├── DEMO.md           # 3-minute demo video script + recording commands
│   ├── TIRION_PROMPT.md  # prompts + local provider setup for building with Tirion
│   ├── LIVE_VERIFICATION.md  # what was verified live (and what remains external)
│   ├── SUBMISSION.md     # submission fields, feedback notes, social post drafts
│   ├── tirion-sessions/  # prompts + results of the Tirion sessions that built features
│   └── assets/           # morning report dashboard screenshot
├── sonar-project.properties
├── .github/workflows/ci.yml
├── .env.example
└── package.json
```

## Hackathon checklist and docs

- [docs/HACKATHON.md](docs/HACKATHON.md) — rules, deadlines (hacking Dec 17 12:01 AM IST → submissions Dec 23 11:59 PM IST), prizes, judging scorecard, and the full submission checklist.
- [docs/DEMO.md](docs/DEMO.md) — a timed ≤3-minute demo video script covering Tirion, the agents, the 6-hour log, the HTML morning report, and the pull-the-plug test.
- ▶️ [**Demo video (2:20, captioned, voice-free)**](https://github.com/akshutgoyal/nightshifthack/releases/tag/demo-v1) — Tirion sessions, SonarQube gate passing, 6-hour cloud run log, HTML morning report dashboard, and the live pull-the-plug test ([MP4](https://github.com/akshutgoyal/nightshifthack/releases/download/demo-v1/nightshifthack-demo.mp4), [captions](docs/demo-captions.srt)).
- 📊 [**Morning report dashboard (live)**](https://akshutgoyal.github.io/nightshifthack/morning-report.html) — the HTML dashboard from the 6-hour run (`runs/2026-12-21/shift-070534/`), also available as [Markdown](runs/2026-12-21/shift-070534/morning-report.md).
- [docs/TIRION_PROMPT.md](docs/TIRION_PROMPT.md) — prompts for using Tirion to build on this starter + custom OpenAI-compatible provider TOML.
- [docs/LIVE_VERIFICATION.md](docs/LIVE_VERIFICATION.md) — live runs verified on this machine, and exactly which external steps remain.
- [docs/SUBMISSION.md](docs/SUBMISSION.md) — ready-to-use submission fields, feedback-form notes and X/LinkedIn post drafts.

## Current status on this machine

- **Tests/quality:** 83/83 tests pass; SonarJS recommended lint 0 issues; GitHub Actions CI is green on Node 22.
- **SonarQube Cloud:** project `akshutgoyal_nightshifthack` (org `akshutgoyal`) imported; **quality gate OK on `main`** with **0 bugs, 0 vulnerabilities, 0 code smells, 95.9% coverage, ratings A/A/A**, CI scan + quality-gate action running with the `SONAR_TOKEN` secret. `npm run preflight` reports SonarQube ✅.
- **Live model:** local gitignored `.env` uses OpenRouter `deepseek/deepseek-v4.1-flash-1214` (`OPENROUTER_API_KEY`); Tirion uses the same model through a stored `openrouter` provider profile. (Earlier local Command Code credits ran out and Gemini free-tier quota is only 20 requests/day, so OpenRouter's cheap paid model is used for the overnight run.)
- **6-hour shift: COMPLETED** on GitHub Actions workflow **Night Shift 6-hour run** (run `50748185689`, 6h00m36s, finished 18:35 IST 2026-12-21; log in `runs/2026-12-21/shift-070534/`). 24 cycles (every 15 min): cycle-001 and cycle-013 each detected the two fixture flakes, real Tirion fixed them, verification passed, and both merged only after the real SonarQube gate returned OK (the second-half job started with a fresh target fixture, hence the second fix); 22 quiet `nothing_to_do` cycles. `morning-report.md` + `morning-report.html` include the SonarQube Cloud snapshot (gate OK, 0 issues, 95.9% coverage). `npm run preflight` is **READY** (7 pass, 0 fail, 1 optional target warning).
- **Demo video: RECORDED** — 2:20 (≤3:00), 1366×768, 30 fps, H.264, voice-free with burned-in captions, published at https://github.com/akshutgoyal/nightshifthack/releases/tag/demo-v1 (captions also in `docs/demo-captions.srt`).
- **Still required for submission:** register on WeMakeDevs and submit (repo + SonarQube link + video + feedback form), fill the feedback form on Tirion & Omega, star `future-agi/omega`, and optionally post on X/LinkedIn for the bonus.
