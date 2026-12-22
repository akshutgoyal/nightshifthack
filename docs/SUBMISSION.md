# Submission pack — Night Shift hackathon

Use this for the WeMakeDevs submission form, the demo video description, and the bonus social posts. Replace `[X POST LINK]` and `[LINKEDIN POST LINK]` with your actual post links before submitting.

## Links

- **Repository:** https://github.com/akshutgoyal/nightshifthack
- **SonarQube Cloud project:** https://sonarcloud.io/project/overview?id=akshutgoyal_nightshifthack
- **Hackathon page:** https://www.wemakedevs.org/hackathons/nightshift
- **Omega (starred for bonus draw):** https://github.com/future-agi/omega
- **Demo video (2:20, captioned, voice-free, 1366×768, 6.5 MB):** upload `/home/akshut/nightshifthack-demo.mp4` to **YouTube (Unlisted) or Loom** and paste that link into the form (the form accepts YouTube/Loom only). Backup download: [GitHub release `demo-v1`](https://github.com/akshutgoyal/nightshifthack/releases/tag/demo-v1) · direct MP4: https://github.com/akshutgoyal/nightshifthack/releases/download/demo-v1/nightshifthack-demo.mp4 · captions: `docs/demo-captions.srt`
  - YouTube title: `Night Shift — Flaky Test Hunter | Night Shift Hackathon 2026 (2:20)`
  - YouTube description: `Two Omega agents hunt flaky tests overnight, hand every fix to Sonar's Tirion, and merge only when the SonarQube Cloud quality gate passes. 6-hour cloud run log + live pull-the-plug crash recovery proof. Repo: https://github.com/akshutgoyal/nightshifthack · SonarQube: https://sonarcloud.io/project/overview?id=akshutgoyal_nightshifthack`
  - Do not upload `/home/akshut/Downloads/nightshifthack.mp4` (its narration and added subtitles are out of sync with the scenes and overlap the original captions).
- **6-hour run log:** `runs/2026-12-21/shift-070534/` (timestamped `nightshift.log`, `events.jsonl`, per-cycle artifacts, `morning-report.md`, `morning-report.html`; GitHub Actions run `50748185689`)
- **Morning report dashboard (live):** https://akshutgoyal.github.io/nightshifthack/morning-report.html · **Markdown digest:** https://github.com/akshutgoyal/nightshifthack/blob/main/runs/2026-12-21/shift-070534/morning-report.md

## Submission fields

**Project title:** Night Shift — Flaky Test Hunter

**One-line pitch:** Two Omega agents hunt flaky tests overnight, hand every fix to Sonar's Tirion, and only merge (or open a PR) after fresh verification passes and the SonarQube quality gate is green.

**Description (short):**
Night Shift — Flaky Test Hunter is a durable two-agent crew on Future AGI's Omega that watches a repository's test suite overnight. The Scout runs the suite across seeded test orders and timezones, finds tests that pass or fail inconsistently, and records a validated triage report. The Fixer hands the repair to Sonar's Tirion (`tirion --prompt`), then re-verifies across fresh seeds/timezones and checks the SonarQube Cloud quality gate. A deterministic finalize guard outside the agents' control merges the branch (or pushes it and opens a pull request with `NIGHTSHIFT_OPEN_PR=1`) only when verification passed and the gate is exactly `OK`; otherwise it discards the branch and leaves `main` untouched. Every superstep is checkpointed atomically, so a SIGKILL mid-job resumes from the last saved step without repeating completed work. The 6-hour unattended shift writes a timestamped run log, a Markdown morning report, and a self-contained HTML dashboard (with an honest "What went wrong" section, UTC timeline, SonarQube Cloud snapshot, and "Needs you" checklist).

**How Tirion and SonarQube work together (Best tier):**
- Every code change goes through real Tirion headless in build mode; its prompt/output are saved per cycle (`tirion-prompt.txt`, `tirion.json`).
- The finalize guard reads `verify.json` and `gate.json` and refuses to merge/open a PR unless verification passed and the SonarQube Web API quality gate returned `OK` (missing token, HTTP/network/JSON errors are fail-closed).
- SonarQube Cloud analyses `main` through `.github/workflows/ci.yml` (tests + LCOV coverage + scan + quality-gate action); the current gate is **OK** with 0 issues, 0 bugs, 0 vulnerabilities, 0 code smells, 95.9% coverage, all ratings A.
- Tirion also built the project's HTML dashboard, SonarQube snapshot and PR mode in three documented headless sessions (`docs/tirion-sessions/`).

**Tech stack:** Node.js 22+, Omega (`@future-agi/omega-core`, `omega-sdk`, `omega-memory`), Tirion CLI, SonarQube Cloud, GitHub Actions, `node:test`.

**Links to submit:**
- GitHub repo: https://github.com/akshutgoyal/nightshifthack
- SonarQube Cloud project: https://sonarcloud.io/project/overview?id=akshutgoyal_nightshifthack
- Run log: https://github.com/akshutgoyal/nightshifthack/tree/main/runs/2026-12-21/shift-070534 (direct: https://github.com/akshutgoyal/nightshifthack/blob/main/runs/2026-12-21/shift-070534/nightshift.log)
- Demo video: `[YOUTUBE OR LOOM URL]` — upload `/home/akshut/nightshifthack-demo.mp4` (public or unlisted); GitHub release MP4 above is only a backup download
- Feedback form on Tirion & Omega: submitted separately (required)
- X post: `[X POST LINK]` (optional bonus)
- LinkedIn post: `[LINKEDIN POST LINK]` (optional bonus)

**Your morning report (form answer):**
Night Shift leaves a self-contained one-page HTML dashboard and a Markdown digest in the run folder after every shift. The 6-hour run's report (`runs/2026-12-21/shift-070534/morning-report.html`) shows KPI cards (24 cycles, 72 probe rounds, 2 flaky tests found, 2 Tirion fixes, 2 merged after the gate passed, 22 quiet cycles), the SonarQube Cloud snapshot (gate OK, 0 bugs/vulnerabilities/code smells, 95.9% coverage, ratings A/A/A), a UTC timeline of detections, Tirion fixes, fresh verification rounds, gate checks and merges, and two deliberately honest sections: **What went wrong** and **Needs you**. For this run both truthfully say "Nothing went wrong during this shift" and "Nothing — all clear." rather than inventing issues; when verification fails, the gate blocks a merge, a PR is left waiting, or a checkpoint resumes, those events are listed there with the reason and needed action. Live dashboard: https://akshutgoyal.github.io/nightshifthack/morning-report.html · Markdown: https://github.com/akshutgoyal/nightshifthack/blob/main/runs/2026-12-21/shift-070534/morning-report.md

## Feedback form notes (Tirion & Omega)

**Tirion — what worked**
- `tirion --prompt` headless mode was easy to call from Node and returned clean text output; build mode fixed both flaky-test bugs in the fixture in ~25-110s depending on model.
- Custom Provider profiles + protected credential storage let us point Tirion at an OpenAI-compatible endpoint and switch providers without exposing keys.
- Sandbox/permission defaults were sensible for an unattended agent (`allow-and-record`, no network by default).

**Tirion — what broke / friction**
- Provider setup for a custom OpenAI-compatible endpoint required digging through the web reference for `[provider_profiles.*]` TOML; the CLI config schema did not list `base_url`/`authentication` clearly.
- Free-tier/provider limits surfaced as long model errors inside a single tool result; a clearer hint would help.
- The OAuth consent page's Authorize button stayed disabled in an automated browser; manual browser sign-in was needed.

**Omega — what worked**
- `AgentWorkflowRunner` + `checkpoint.json` gave real crash recovery: after SIGKILL mid-Fixer, resume skipped probes and Scout and re-ran only the Fixer step.
- Tool input schemas and validation worked well; `liveOrScripted` made keyless tests and live runs share one code path.
- Clean role separation (agent specs with per-agent tool lists) matched the two-agent handoff design.

**Omega — what broke / missing**
- Tool journal warning by default on resume was noisy; setting `journal: false` (idempotent tools) was not obvious.
- Long provider error JSON (e.g., 429 quota errors) propagates verbatim into workflow failure output.
- Docs are huge; a compact "durable workflow + custom model provider" quickstart would speed up onboarding.

## Social posts (bonus)

### X (tag @SonarSource, @FutureAGI_, @WeMakeDevs)

> Built **Night Shift — Flaky Test Hunter** for the @WeMakeDevs #NightShift hackathon: a two-agent crew on @FutureAGI_ Omega that hunts flaky tests overnight, hands every fix to @SonarSource Tirion, and only merges when the SonarQube quality gate passes. Crash-safe checkpoints + 6h run log + morning dashboard. https://github.com/akshutgoyal/nightshifthack

### LinkedIn (tag Sonar, Future AGI, WeMakeDevs)

> I built **Night Shift — Flaky Test Hunter** for the WeMakeDevs Night Shift hackathon. It's a small team of AI agents running on Future AGI's Omega that watches a repository's tests overnight, finds flaky tests by probing different test orders and timezones, and hands every repair to Sonar's Tirion coding agent. Nothing is merged or opened as a PR until fresh verification passes and the SonarQube Cloud quality gate is green — and if the process is killed mid-job, it resumes from its last saved checkpoint without repeating finished steps. The 6-hour unattended shift leaves a timestamped log and an HTML morning report with an honest "what went wrong" section and a SonarQube snapshot.
>
> Thanks to Sonar and Future AGI for the tools, and WeMakeDevs for the hackathon. Repo: https://github.com/akshutgoyal/nightshifthack
>
> #NightShift #SonarQube #Tirion #Omega #AIAgents #FlakyTests

## Final submission checklist

- [x] 6-hour shift completed and `runs/2026-12-21/shift-070534/` pushed to GitHub (`fe7f8ae`)
- [x] `npm run preflight` → READY (7 pass, 0 fail, 1 optional target warning)
- [x] Demo video recorded (**2:20** ≤ 3:00, 1366×768, voice-free with burned-in captions + `docs/demo-captions.srt`); backup copy at https://github.com/akshutgoyal/nightshifthack/releases/tag/demo-v1
- [ ] Demo video uploaded to **YouTube (Unlisted) or Loom** and that link ready for the form (form does not accept a raw MP4 link)
- [ ] Feedback form on Tirion & Omega submitted
- [ ] Registered + submitted on the WeMakeDevs Night Shift page before **Dec 23, 11:59 PM IST**
- [ ] Starred `future-agi/omega`
- [ ] Optional bonus: morning-report webhook + X/LinkedIn posts with links added to submission
