# Night Shift hackathon — rules, prizes and submission checklist

Source: [wemakedevs.org/hackathons/nightshift](https://www.wemakedevs.org/hackathons/nightshift) ·
[Overview](https://www.wemakedevs.org/hackathons/nightshift) ·
[Judges](https://www.wemakedevs.org/hackathons/nightshift/judges) ·
[Schedule](https://www.wemakedevs.org/hackathons/nightshift/schedule) ·
[Rules](https://www.wemakedevs.org/hackathons/nightshift/rules) ·
[Resources](https://www.wemakedevs.org/hackathons/nightshift/resources)

## Key facts

| | |
| --- | --- |
| **Hackathon** | Night Shift by WeMakeDevs, sponsored by **Sonar** and **Future AGI** |
| **Format** | Online, open to everyone; solo or team (prizes shared within a team) |
| **Hacking starts** | Thu, Dec 17, 2026, 12:01 AM IST |
| **Submissions close** | Wed, Dec 23, 2026, 11:59 PM IST |
| **One-liner** | Build a small team of AI agents that does a boring developer job overnight without you |
| **Tools required** | **Tirion** (Sonar's coding agent) to write the project + **Omega** (Future AGI's agent framework) to run the agents |
| **Prize pool** | $5,000 cash + bonus prizes |

### Prizes

- **Best use of both tools** — $1,500 cash
- **Best use of Tirion** — $1,000 cash (picked by Sonar from Tirion scores)
- **Best use of Omega** — $1,000 cash (picked by Future AGI from Omega scores)
- **Best Morning Report (bonus)** — AirPods 5 for every team member (clear, useful, honest, fun report of the night's work, shown in the demo)
- **Star Omega draw (bonus)** — star [future-agi/omega](https://github.com/future-agi/omega) before submissions close; one random registered participant wins an Apple HomeView
- **Best social media post (bonus)** — Keychron mechanical keyboard; post on both X and LinkedIn before submissions close, say it is for the Night Shift hackathon, tag:
  - X: [@SonarSource](https://x.com/SonarSource), [@FutureAGI_](https://x.com/FutureAGI_), [@WeMakeDevs](https://x.com/WeMakeDevs)
  - LinkedIn: [Sonar](https://www.linkedin.com/company/sonarsource/), [Future AGI](https://www.linkedin.com/company/futureagi/), [WeMakeDevs](https://www.linkedin.com/company/wemakedevs)
  - Add the post links when submitting.

**To win any prize your project must use both tools.** A project that uses only one cannot win.

## What you must submit

1. **Public GitHub repo** with the project, started during the hackathon. README explains what the agents do and how to run them.
2. **SonarQube Cloud project link** with the **quality gate passing on the main branch**.
3. **Run log** showing the agents worked on their own for **at least 6 hours** during the hackathon (saved in `runs/` in the repo).
4. **Demo video, 3 minutes or less**, showing Tirion building the project, the agents at work, and the pull-the-plug test.
5. **Short feedback form on Tirion and Omega** — what worked, what broke, what's missing (goes to Sonar and Future AGI). Linked from the WeMakeDevs project/submission page.

Also add your repo, SonarQube project link, demo video, feedback form, and (for the bonus) X/LinkedIn post links on the WeMakeDevs submission page **before Dec 23, 11:59 PM IST**.

## Qualification requirements (checked for every submission)

- Built with **Tirion**, repo connected to **SonarQube**, and the **quality gate passes on `main`**.
- Agents run on **Omega** and work on their own for **at least 6 hours**, with a log to show it.
- Passes the **pull-the-plug test**: stop the program in the middle of a job, start it again, and it carries on from where it stopped (no repeated finished work).
- Demo video is **≤ 3 minutes** and shows all of the above.

## Judging scorecard (finalists, 100 points)

| Points | Criterion | What judges look for |
| --- | --- | --- |
| 25 | **How well you used Tirion and SonarQube** (Sonar) | Tirion is central to how the project was built, SonarQube issues are found/fixed visibly, quality gate passes on real code (not a nearly empty repo) |
| 25 | **How well you used Omega** (Future AGI) | Clear agent roles that hand work to each other, progress saved with no finished work repeated after restart, long unattended run with readable log |
| 20 | **How well the two tools work together** (Sonar + Future AGI) | Good → Better → Best (below); tie-break favours higher score here |
| 20 | **Would a real team leave this running?** (WeMakeDevs) | Chore is a real one; agents' work can be trusted |
| 10 | **Demo video** (WeMakeDevs) | Clear in ≤ 3 minutes, shows both tools and the pull-the-plug test |

**Tie-break:** higher "work together" score wins.

### Good / Better / Best use of both tools

1. **Good** — built it with Tirion and it runs on Omega.
2. **Better** — Omega agents also read SonarQube results (failed checks, open issues) and act on them.
3. **Best** — Omega agents hand **every code change to Tirion**, and **nothing gets merged until SonarQube passes it**.

Top finalists may have the pull-the-plug test run by judges themselves, so keep the checkpoint/resume path real and repeatable.

## Our project: Flaky Test Hunter

Chosen idea: **Flaky test hunter**. Omega agents rerun tests overnight and find tests that fail at random, then Tirion fixes them. Why this chore:

- Real, recurring developer pain (order-dependent shared state and timezone-dependent dates are classic flakes).
- Self-contained demo fixture (`fixtures/demo-repo`) reproduces both bugs deterministically via seeded test order and timezone.
- Cleanly hits the **Best** tier: Scout classifies flakes, Fixer hands every patch to **Tirion** (`tirion --prompt`), and the deterministic finalize guard merges only when fresh verification passes **and** the **SonarQube quality gate** returns `OK` (fail-closed without token).
- Natural **Best Morning Report** bonus: `morning-report.md` **and a self-contained one-page `morning-report.html` dashboard** (built with Tirion) with summary KPIs, SonarQube Cloud snapshot, honest "What went wrong", timeline and "Needs you" (including PRs awaiting review), optionally posted to Slack/Discord.
- Strong Omega story: two agents with distinct tools and handoff, atomic checkpoint after every superstep, agent-tool guardrails, crash-safe shift loop, readable timestamped logs.

Other official ideas (if you pivot or extend): tech debt night crew, dependency night watch, issue triage desk, overnight incident watcher, docs drift fixer, pull request babysitter, alert triage desk, config drift checker. See the hackathon page for details.

## Checklist — what is done vs what you must do

### Already done

- [x] Project scaffold on Omega packages (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` from npm — nothing from `@omega/*` scope)
- [x] Two agents with clear roles and handoff + durable checkpoint/resume + timestamped `runs/` logs
- [x] Pull-the-plug demo script (`npm run demo:crash`) passing keyless **and** verified live with real model + real Tirion against a local mock gate ([LIVE_VERIFICATION.md](LIVE_VERIFICATION.md))
- [x] Morning report: Markdown + one-page HTML dashboard + SonarQube Cloud project snapshot + optional Slack/Discord webhook (HTML dashboard and snapshot built with Tirion sessions 01–02)
- [x] Optional PR mode after gate pass (`NIGHTSHIFT_OPEN_PR=1`): pushes verified branch + opens `gh pr create` PR for human review, fail-closed (built with Tirion session 03)
- [x] `preflight` submission readiness checker (`npm run preflight`)
- [x] 83 tests + coverage (`npm run test:coverage` → `coverage/lcov.info`), SonarJS recommended-rule lint clean
- [x] `sonar-project.properties` + `.github/workflows/ci.yml` (tests → coverage → Sonar scan → quality gate), CI green on Node 22
- [x] `.env.example`, README, DEMO, TIRION_PROMPT, LIVE_VERIFICATION and `docs/tirion-sessions/` evidence
- [x] Omega CLI 1.5.0 and Tirion CLI 0.5.0 installed on this machine
- [x] Live Omega model configured in local gitignored `.env` (OpenRouter `deepseek/deepseek-v4.1-flash-1214`) and live cycles verified end-to-end (Scout triage → real Tirion fix → verification → real SonarQube gate → merge)
- [x] Tirion authenticated (stored `openrouter` provider profile, previously `ccgoat`/`gemini`); three real Tirion sessions built features (commits `0a5325b`, `2eb9ffa`, `b7cb4c5`)
- [x] **SonarQube Cloud**: org `akshutgoyal` + project `akshutgoyal_nightshifthack` imported; `SONAR_TOKEN` set in `.env` and GitHub secret; CI scan + quality gate action green; **gate OK on `main` with 0 issues, 95.9% coverage, all ratings A**
- [x] Security hardening cleared all SonarQube findings (`jssecurity:S8707` path injection, sort-comparator bugs, CI workflow pinning/ignore-scripts); `npm run preflight` shows SonarQube ✅
- [x] Public GitHub repo pushed: https://github.com/akshutgoyal/nightshifthack (CI green; Sonar scan steps skip until `SONAR_TOKEN` secret exists)

### Still required (external accounts / time / recording)

- [x] **6-hour unattended shift completed** on GitHub Actions (run `50748185689`, 6h00m36s, finished 18:35 IST 2026-12-21): 24 cycles, 2 flake fixes merged after real SonarQube gate OK, 22 quiet cycles; log + `morning-report.md` + `morning-report.html` pushed to `main` in `runs/2026-12-21/shift-070534/` (`fe7f8ae`)
- [x] `npm run preflight` → **READY** (7 pass, 0 fail, 1 optional target-repo warning); latest CI + SonarQube gate green
- [x] **Demo video** recorded (2:20 ≤ 3:00, captioned, voice-free) following [DEMO.md](DEMO.md): real Tirion feature sessions, SonarQube gate passing, 6h cloud run log, HTML morning report dashboard, and the live pull-the-plug test (`npm run demo:crash -- --live` against the real gate) with `[PROOF]` PASS — published at https://github.com/akshutgoyal/nightshifthack/releases/tag/demo-v1
- [x] **Best Morning Report bonus** shown in demo (HTML dashboard; Slack/Discord webhook `MORNING_REPORT_WEBHOOK_URL` optional)
- [ ] **Star `future-agi/omega`** on GitHub (bonus draw)
- [ ] **Feedback form on Tirion and Omega** submitted (required; goes to Sonar + Future AGI)
- [ ] **Register + submit on the WeMakeDevs Night Shift page** before **Dec 23, 11:59 PM IST** with repo link, SonarQube project link (`https://sonarcloud.io/project/overview?id=akshutgoyal_nightshifthack`), demo video, feedback form (+ X/LinkedIn post links for the social bonus)
- [ ] **Social bonus (optional):** post on both X and LinkedIn saying it is for the Night Shift hackathon and tagging Sonar, Future AGI and WeMakeDevs

### Suggested order of next steps

1. **Register + star:** sign in on the [WeMakeDevs Night Shift page](https://www.wemakedevs.org/hackathons/nightshift) (creates your submission entry) and star [future-agi/omega](https://github.com/future-agi/omega) while logged in.
2. **SonarQube Cloud (the main blocker):** sign up/login at SonarQube Cloud with GitHub → create organization `akshutgoyal` (default for a personal account) → import `akshutgoyal/nightshifthack` → project key should be `akshutgoyal_nightshifthack` (if not, update `sonar-project.properties` and `SONAR_PROJECT_KEY`) → generate a user token → add it as GitHub Actions secret `SONAR_TOKEN` and in `.env` as `SONAR_TOKEN=...`. Trigger CI (`git commit --allow-empty -m "ci: trigger scan" && git push` or re-run the workflow) and confirm the scan + **Quality Gate Passed** on `main`. Run `npm run preflight`: it should now fail only on the missing 6-hour run.
3. **Live smoke test with the real gate:** `npm run demo:reset && npm run cycle` — expect `merged` (with commit) or `blocked_by_quality_gate` explaining why; inspect `runs/.../gate.json`, `verify.json`, `tirion.json`, `outcome.json`. Then `npm run demo:crash -- --live` (expect `merged`, proof PASS).
4. **Six-hour overnight run:** schedule a 6-hour window when the machine stays awake and online, run `npm run nightshift:6h`. It resumes if interrupted (rerun the same command). Keep the terminal/log for the demo, then commit the produced `runs/<date>/shift-*/` folder. `npm run preflight` should now be **READY**. Optional: set `MORNING_REPORT_WEBHOOK_URL` (Slack/Discord incoming webhook) before the run so the report posts itself for the bonus.
5. **Demo video — DONE:** recorded (2:20, captioned) following [DEMO.md](DEMO.md): real Tirion sessions/commits, SonarQube gate passing, 6h cloud run log, HTML morning report dashboard, and the live pull-the-plug test with `[PROOF]` PASS. Published at https://github.com/akshutgoyal/nightshifthack/releases/tag/demo-v1
6. **Bonus social post:** share screenshots/clips on both X and LinkedIn, say it is for the Night Shift hackathon, tag @SonarSource/@FutureAGI_/@WeMakeDevs on X and Sonar/Future AGI/WeMakeDevs on LinkedIn. Keep the post links for the submission form.
7. **Submit + feedback form:** submit the repo, SonarQube project link, demo video, feedback form, and post links on the WeMakeDevs project page **before Dec 23, 11:59 PM IST**; fill the feedback form on Tirion and Omega (what worked, what broke, what's missing).
8. **If time remains:** use Tirion on any open SonarQube issues, optionally demo `NIGHTSHIFT_OPEN_PR=1` PR mode against a dedicated target clone, and keep `npm run preflight` green.
