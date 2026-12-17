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
- Natural **Best Morning Report** bonus: `morning-report.md` with summary, honest "What went wrong", timeline and "Needs you", optionally posted to Slack/Discord.
- Strong Omega story: two agents with distinct tools and handoff, atomic checkpoint after every superstep, agent-tool guardrails, crash-safe shift loop, readable timestamped logs.

Other official ideas (if you pivot or extend): tech debt night crew, dependency night watch, issue triage desk, overnight incident watcher, docs drift fixer, pull request babysitter, alert triage desk, config drift checker. See the hackathon page for details.

## Checklist — what is done vs what you must do

### Already set up in this repo

- [x] Project scaffold on Omega packages (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` from npm — nothing from `@omega/*` scope)
- [x] Two agents with clear roles and handoff + durable checkpoint/resume + timestamped `runs/` logs
- [x] Pull-the-plug demo script (`npm run demo:crash`) passing keyless
- [x] Morning report generator + optional Slack/Discord webhook
- [x] 55 tests + coverage (`npm run test:coverage`) producing `coverage/lcov.info`
- [x] `sonar-project.properties` + `.github/workflows/ci.yml` (tests → coverage → Sonar scan → quality gate)
- [x] `.env.example`, README, demo script doc, Tirion prompt doc
- [x] Omega CLI 1.5.0 and Tirion CLI 0.5.0 installed on this machine
- [ ] Real model provider key configured for Omega (`.env`: `OMEGA_LIVE_MODEL` + vendor key)
- [ ] Tirion authenticated (`tirion auth login` or `tirion auth set <provider>`; verify with `tirion doctor`)
- [ ] Further development done *with Tirion* (see `docs/TIRION_PROMPT.md`) so the project is genuinely built with it
- [ ] Public GitHub repo pushed and imported into SonarQube Cloud; quality gate passing on `main`
- [ ] `SONAR_TOKEN` set locally in `.env` and as a GitHub Actions secret `SONAR_TOKEN`; CI scan green
- [ ] Unattended **6-hour** shift run with real model + real Tirion + green gate (`npm run nightshift:6h`), log committed under `runs/`
- [ ] Pull-the-plug test recorded live (`npm run demo:crash -- --live` or manual kill + restart)
- [ ] Demo video recorded (≤ 3:00) following `docs/DEMO.md`
- [ ] Morning report bonus shown in demo (and posted to Slack/Discord if you want)
- [ ] Starred `future-agi/omega` on GitHub (bonus draw)
- [ ] Feedback form on Tirion and Omega submitted (required)
- [ ] Registered and submitted on the WeMakeDevs project page before **Dec 23, 11:59 PM IST**, with repo + SonarQube link + video + feedback form (+ X/LinkedIn links if going for the bonus social post)

### Suggested order of next steps

1. **Register** on the WeMakeDevs Night Shift page (Sign in with GitHub) so the clock and submission form are available.
2. **Get credentials:**
   - Omega model: free-tier options include Google Gemini (`GEMINI_API_KEY`) or Groq (`GROQ_API_KEY`); set `OMEGA_LIVE_MODEL` in `.env`.
   - Tirion: `tirion auth login` (you can use API key, ChatGPT sign-in or GitHub Copilot). Confirm `tirion doctor` shows the provider configured.
3. **Publish + Sonar:** push this repo to GitHub (public), sign up at SonarQube Cloud with GitHub, import the repo, add `SONAR_TOKEN` to GitHub Secrets, push a commit and confirm the CI scan + quality gate pass on `main`. Update `sonar-project.properties` if SonarQube generated a different project key or organization. Copy the token into `.env`.
4. **Use Tirion to build:** open Tirion in this folder and give it focused tasks (see `docs/TIRION_PROMPT.md`) — e.g. add a PR-opening step after the gate, enrich the morning report, add a SonarQube issue-driven follow-up, fix any SonarQube issues. Commit on top of the starter so history shows Tirion's work.
5. **Smoke tests:** `npm run demo:reset`, then `npm run cycle` with real credentials; open `runs/.../outcome.json`, `tirion.json`, `gate.json`, `verify.json`; you should see `merged` only if the SonarQube gate is `OK`. Then run `npm run demo:crash -- --live` and fix anything that differs from the dry run.
6. **Six-hour run:** schedule a convenient 6-hour window (e.g. overnight) and run `npm run nightshift:6h` (or `node src/cli.js shift --hours 6 --interval-minutes 15`). Keep the machine awake. Commit the produced `runs/<date>/shift-*/` directory and `morning-report.md`. If it is interrupted, run the same command again — it resumes.
7. **Record the demo:** follow `docs/DEMO.md` (≤ 3:00). Show Tirion building, agents at work, the 6h log, the morning report, and the pull-the-plug test.
8. **Extras:** star Omega, optionally post on X + LinkedIn with the four required tags, and set `MORNING_REPORT_WEBHOOK_URL` to post the morning report to Slack/Discord for the bonus.
9. **Submit** before the deadline with all links, and fill the feedback form on Tirion and Omega.
