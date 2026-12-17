# Demo video script (≤ 3 minutes)

Judging gives 10 points for a clear ≤ 3:00 video that shows **both tools** and the **pull-the-plug test**, and checks qualification requirements from the video. Keep it tight and honest.

## Before you hit record

- [ ] `.env` has a real live model (`OMEGA_LIVE_MODEL` + provider key), `SONAR_TOKEN`, and `SONAR_PROJECT_KEY` for the project whose quality gate you are showing.
- [ ] `tirion auth login` is done and `tirion doctor` shows the provider configured.
- [ ] The repo is pushed to GitHub, SonarQube Cloud imported it, and the CI scan on `main` has passed the quality gate (have the SonarQube dashboard tab open).
- [ ] A real 6-hour shift has already completed and its `runs/<date>/shift-*/` folder is in the repo (have the 6h `nightshift.log` / `morning-report.md` open in an editor or terminal).
- [ ] `npm run demo:reset` has been run so `.nightshift/target` has the flaky fixture fresh.
- [ ] Terminal font size is large (16pt+), no secrets or token values are visible on screen, notifications silenced.
- [ ] Optional: `MORNING_REPORT_WEBHOOK_URL` set so the report also lands in Slack/Discord.

## Timed outline

### 0:00 – 0:20 — The problem & the crew

- "I'm hunting flaky tests overnight with a two-agent crew on Omega, fixing with Sonar's Tirion, and gating every merge with SonarQube Cloud."
- Show `README.md` architecture quickly (or `docs/`): **Scout** triages probe rounds across seeded test orders and timezones; **Fixer** hands the repair to Tirion; a deterministic **finalize guard** merges only if fresh verification passes and the SonarQube quality gate is `OK`.

### 0:20 – 0:55 — Built with Tirion (+ SonarQube passing)

- Show Tirion working on the repo: either a recorded `tirion` session or a quick headless run, e.g.
  ```bash
  tirion --prompt "Review src/tools.js and suggest one improvement with tests; run npm test after changing."
  ```
  (Or show the terminal history / `git log` from the feature commits you made with Tirion, plus `runs/.../tirion-prompt.txt` & `tirion.json` from a cycle.)
- Cut to the SonarQube Cloud dashboard for the project: **Quality gate: Passed** on `main`, plus issues/coverage from the CI analysis.
- One sentence on how changes are checked: `tirion --prompt` is called for every fix; SonarQube is the merge gate (fail-closed).

### 0:55 – 1:35 — Agents at work (one live or logged cycle)

- Run a single cycle live (pre-warmed terminal; it takes seconds with the fixture):
  ```bash
  npm run cycle
  ```
  or open the latest completed cycle folder under `runs/` if you are short on time.
- Narrate what appears in the log:
  - `probe_1..3` — same suite, different seeded order/timezone; two flakes surface (`cache: starts empty`, `date: labels a UTC instant ...`).
  - **Scout** calls `record_triage` — classification validated against the probe data.
  - **Fixer** calls `tirion_fix` — real Tirion patches `src/date-label.js` (UTC getters) and `tests/cache.test.mjs` (cache clear), output saved to `tirion.json`.
  - `verify_fix` — fresh seeds/timezones, all 5 tests pass every round.
  - `check_sonar_gate` — SonarQube API returns `OK` (`gate.json`).
  - `finalize` — guard merges the branch into `main` (`outcome.json`), `fix.patch` saved; show `git -C .nightshift/target log --oneline --graph -4` (or the log line if `blocked_by_quality_gate` were red — it would discard the branch instead).
- Emphasise: agents cannot merge on their own; the guard only merges on verify OK + gate OK.

### 1:35 – 2:05 — Six-hour unattended run + morning report (bonus)

- Show the 6-hour shift log with timestamps spanning the night:
  ```bash
  ls runs/<date>/shift-*/
  head -n 20 runs/<date>/shift-*/nightshift.log
  npm run report
  ```
- Show `morning-report.md`: summary counts, **What went wrong** (honest), **Timeline (UTC)**, **Needs you**.
- Mention the agents ran unattended for 6 hours with a readable timestamped log and the report was saved (and optionally posted to Slack/Discord).
- If your shift had an interruption/resume, point to the `RESUME` line — great evidence.

### 2:05 – 2:45 — Pull-the-plug test

- Run:
  ```bash
  npm run demo:crash -- --live
  ```
  (Live mode uses real model + real Tirion + real SonarQube gate; the script SIGKILLs the cycle mid-`tirion_fix` after `probe_1..3` and `scout` checkpointed, prints the saved checkpoint `next [fixer]`, step 6 of 8, restarts with `resume`, and proves probes were logged exactly 3 times and Scout ran once.)
- Show the key lines: `SIGKILL sent ...`, `checkpoint on disk: ... next [fixer]`, `RESUME resuming ...`, `probe rounds logged: 3 (expected 3 - completed probes were not re-run)`, `PASS`.
- Optional alternative if short on time: show a manual kill of `npm run cycle` in one terminal and re-running it — it auto-resumes from the checkpoint.

### 2:45 – 3:00 — Close

- "Two agents on Omega, every fix handed to Tirion, nothing merged until SonarQube passes, crash-safe checkpoints, morning report in `runs/`. Repo link in the description." Stop before 3:00.

## Command cheat sheet

```bash
# one-off checks
npm test
npm run status
npm run demo:reset

# single real cycle
npm run cycle

# live pull-the-plug proof (for the recording)
npm run demo:crash -- --live

# six-hour unattended shift (run ahead of recording)
npm run nightshift:6h

# morning report
npm run report
```

## Recording tips

- Record with OBS / asciinema / screen recorder; trim waits and dead time; hard cap **3:00**.
- Blur or avoid showing `.env`, tokens, or personal account pages.
- Show the SonarQube **Passed** quality gate explicitly — judges check it.
- If live credentials are not ready, you can rehearse with the keyless dry run (`npm run demo:crash`, `npm run cycle -- --keyless`), but the final video must show real Tirion, real agents, and the real SonarQube gate passing.
