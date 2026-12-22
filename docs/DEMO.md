# Demo video script (≤ 3 minutes)

Judging gives 10 points for a clear ≤ 3:00 video that shows **both tools** and the **pull-the-plug test**, and qualification checks look for the repo, SonarQube gate, Omega agents, 6-hour log, crash recovery and demo in the video.

## Recorded demo (ready to submit)

- **Video (2:20, 1366×768, 30 fps, voice-free with burned-in captions):** https://github.com/akshutgoyal/nightshifthack/releases/tag/demo-v1 — direct MP4: https://github.com/akshutgoyal/nightshifthack/releases/download/demo-v1/nightshifthack-demo.mp4
- **Sidecar captions:** [`docs/demo-captions.srt`](demo-captions.srt)
- **What it shows:** intro → real Tirion feature sessions/commits + per-cycle `tirion.json` → SonarQube Cloud **Quality gate Passed, 0 issues, 95.9% coverage, rating A** (public page) → 6-hour cloud run `shift-070534` (24 cycles, 2 merged after gate OK, 22 quiet) → HTML morning report dashboard → **live pull-the-plug** `npm run demo:crash -- --live` (SIGKILL mid-Fixer, resume at step 6 of 8, real Tirion fix, verification, real SonarQube gate OK, `[PROOF]` 3 probes / 1 Scout / 1 resume / PASS) → outro with repo + SonarQube links.
- The recording used only public/committed repo content and public SonarQube page (no `.env`, tokens, or private terminal).

## Before you hit record

- [ ] `npm run preflight` — every required check ✅ (live model, Tirion auth, SonarQube gate OK, public GitHub remote, completed live ≥6h shift under `runs/`). Target-repo warning is fine.
- [ ] `.env` has the real live model, `SONAR_TOKEN`, and `SONAR_PROJECT_KEY` for the project whose quality gate you show (never show `.env` on camera).
- [ ] `tirion auth status` shows the configured provider; the GitHub repo is pushed; the **latest CI run on `main` is green with the SonarQube scan + quality gate passing** — have the SonarQube Cloud dashboard open in a tab.
- [ ] A real **6-hour** shift has completed with the real gate; its `runs/<date>/shift-*/` folder is committed. Open `morning-report.html` in a browser tab for the dashboard shot.
- [ ] `docs/tirion-sessions/` and `git log --oneline` are handy to show what Tirion built (commits `0a5325b`, `2eb9ffa`, `b7cb4c5`).
- [ ] `npm run demo:reset` was run so `.nightshift/target` has the flaky fixture fresh.
- [ ] Terminal font 16pt+, notifications silenced, no tokens/secrets/account credentials visible.

## Timed outline

### 0:00 – 0:20 — Problem & crew

- "I'm hunting flaky tests overnight with a two-agent crew on Omega, fixing with Sonar's Tirion, and gating every merge/PR with SonarQube Cloud."
- Show the README architecture diagram briefly: **Scout** triages probe rounds across seeded test orders and timezones; **Fixer** hands the repair to Tirion; a deterministic **finalize guard** merges (or opens a PR) only after fresh verification passes **and** the SonarQube quality gate returns `OK` — otherwise the branch is discarded.

### 0:20 – 0:55 — Built with Tirion (+ SonarQube gate passing)

- Show that the project itself was built with Tirion:
  - open `docs/tirion-sessions/` (prompts + outcomes) and `git log --oneline -6`, pointing at the three Tirion-built features (HTML morning-report dashboard, SonarQube snapshot, PR mode);
  - optionally run a quick live Tirion command, e.g.
    ```bash
    tirion --prompt "Review src/tools.js and suggest one improvement; explain your reasoning only."
    ```
    or show a cycle's `tirion-prompt.txt` / `tirion.json` from the Fixer handing a repair to Tirion.
- Cut to the **SonarQube Cloud dashboard** for the project: quality gate **Passed** on `main`, coverage/issues from the latest CI analysis (`.github/workflows/ci.yml` + `sonar-project.properties`).
- One sentence: every agent code change goes through `tirion --prompt`, and SonarQube is the merge/PR gate (fail-closed).

### 0:55 – 1:35 — Agents at work (live or logged cycle)

- Run one cycle live (pre-warmed terminal; fixture takes ~1 min with real Tirion):
  ```bash
  npm run cycle
  ```
  or open the latest completed cycle folder under `runs/` if short on time.
- Narrate the log:
  - `probe_1..3` — same suite, different seeded order/timezone; two flakes surface (`cache: starts empty`, `date: labels a UTC instant ...`).
  - **Scout** (live Omega agent) calls `record_triage` — classification validated against raw probe data.
  - **Fixer** (live Omega agent) calls `tirion_fix` — real Tirion patches the target repo (UTC getters in `src/date-label.js`, cache cleanup in `tests/cache.test.mjs`), output saved to `tirion.json`.
  - `verify_fix` — fresh seeds/timezones, all 5 tests pass every round.
  - `check_sonar_gate` — SonarQube API returns `OK` (`gate.json`).
  - `finalize` — guard merges (`outcome.json` + `fix.patch`) or, with `NIGHTSHIFT_OPEN_PR=1`, pushes and opens a PR (`prUrl`) for review. Show `git -C .nightshift/target log --oneline --graph -4` or the PR.
- Emphasise: agents cannot merge/open a PR themselves; the guard only acts on verify OK + gate OK, and discards the branch otherwise.

### 1:35 – 2:05 — Six-hour unattended run + morning report (bonus)

- Show the 6-hour shift artifacts with timestamps spanning the night:
  ```bash
  ls runs/<date>/shift-*/
  head -n 20 runs/<date>/shift-*/nightshift.log
  npm run report
  ```
- Open `runs/<date>/shift-*/morning-report.html` (one-page dashboard) and point out: KPI cards (cycles, probes, flaky tests, Tirion fixes, verification, quality gate, merged, PRs, quiet cycles), **SonarQube Cloud snapshot** (quality gate, bugs, coverage, ratings), **What went wrong** (honest), **Timeline (UTC)**, and **Needs you** checklist. Mention `morning-report.md` and the optional Slack/Discord webhook (`MORNING_REPORT_WEBHOOK_URL`) posted the same report.
- If there was an interruption/resume, point at the `RESUME` line / "picked up interrupted work at step X of 8" in the timeline.

### 2:05 – 2:45 — Pull-the-plug test

- Run (with real credentials + real gate):
  ```bash
  npm run demo:crash -- --live
  ```
  The script starts a cycle, SIGKILLs it mid-`tirion_fix` after `probe_1..3` and `scout` checkpointed (`next [fixer]`, step 6 of 8), restarts with `resume`, and proves probe rounds were logged exactly 3 times and Scout ran once (`PASS: ... resumed from its last saved step without repeating completed work`) while the resumed Fixer finishes and the guard merges/opens PR after gate OK.
- Show the key lines: `SIGKILL sent...`, `checkpoint on disk: ... next [fixer]`, `RESUME resuming ...`, `probe rounds logged: 3`, `Scout triage calls: 1`, `PASS`.
- Optional alternative: show a manual Ctrl+C/kill of a running `npm run cycle`, then rerunning the same command — it auto-resumes from the checkpoint.

### 2:45 – 3:00 — Close

- "Two Omega agents, every fix handed to Tirion, nothing merged or opened as a PR until SonarQube passes, crash-safe checkpoints, a 6-hour run log and a morning-report dashboard. Repo link in the description." Stop before 3:00.

## Command cheat sheet

```bash
npm run preflight             # readiness checklist (live model, Tirion, SonarQube, GitHub, 6h log)
npm test                      # 83 keyless tests
npm run status
npm run demo:reset

npm run cycle                 # single real cycle
npm run demo:crash -- --live  # live pull-the-plug proof for the recording

npm run nightshift:6h         # 6-hour unattended shift (run ahead of recording; commit runs/<date>/shift-*/)
npm run report                # Markdown + HTML morning report for the latest run
```

## Recording tips

- Record with OBS / asciinema / screen recorder; trim waits and dead time; hard cap **3:00**.
- Blur or avoid showing `.env`, tokens, or account pages with credentials.
- Show the **SonarQube Cloud quality gate Passed** and the **HTML dashboard** explicitly — judges check both, and the dashboard is a bonus differentiator.
- You can rehearse with the keyless dry run (`npm run demo:crash`, `npm run cycle -- --keyless`), but the final video must show real Tirion, the live Omega agents, and the real SonarQube Cloud gate passing.
