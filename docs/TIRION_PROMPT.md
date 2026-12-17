# Using Tirion to build and extend this project

The hackathon requires the project to be **built with Tirion** (not just call it at runtime), and judging gives 25 points for how central Tirion and SonarQube are to how the project was built. The starter scaffold is in place; use Tirion for the next development passes so the code, commits and README show real Tirion work.

## 1. Connect Tirion

```bash
tirion auth login          # API key, ChatGPT or GitHub Copilot (interactive)
# or non-interactive:
tirion auth set <provider> # paste key on stdin, e.g. `tirion auth set anthropic < key.txt`
tirion doctor              # provider section should be ok, not "not configured"
```

## 2. Official "one prompt" starter (reference)

The hackathon page suggests this prompt for an empty folder:

> Create a new Node.js project for an Omega agent team. Install `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory` from npm (never install anything from the `@omega` scope). Use `github.com/future-agi/omega` as the reference, especially `examples/cookbook/39-crash-safe-workflow` and `examples/cookbook/41-nightly-scheduled-agent`. Build two agents that work together on flaky-test hunting (rerun tests overnight, detect flaky tests, have Tirion fix them, verify and gate with SonarQube). Save their progress to disk so a restarted process picks up from its last saved step, and write a timestamped log of every step to a `runs/` folder. Add a README with setup steps and a `.env.example` file. Plan first, then build, and keep the SonarQube checks passing.

This repo already implements that starter (plus a guarded merge, morning report, tests and CI). Use the follow-up prompts below in Tirion instead of recreating from scratch.

## 3. Suggested Tirion follow-up prompts

Paste these into Tirion opened in this folder (`tirion` or `tirion --prompt "..."`), one at a time, reviewing and committing each change:

1. **Plan and audit**
   > Plan first, then review this repository against the Night Shift hackathon requirements in `docs/HACKATHON.md`. List gaps in the SonarQube/Tirion/Omega integration and the three highest-impact improvements. Do not edit files in this step.
2. **Pull request flow after the gate**
   > Extend the finalize guard in `src/git-target.js` and `src/tools.js` so that after verification passes and the SonarQube quality gate returns OK, the fix branch is pushed and a pull request is opened with `gh pr create` (when a git remote is configured), and a PR URL is saved in `outcome.json`. Keep the local merge fallback, add tests, and keep `npm run test:coverage` green.
3. **Read SonarQube issues and act on them (Better/Best tier)**
   > Add an Omega tool that fetches open SonarQube issues from `SONAR_HOST_URL/api/issues/search` for the project, filters safe/low-risk ones, and feeds them to the Fixer as an additional triage queue alongside flaky tests. Fail closed if the fetch fails, add unit tests with a mocked fetch, and keep the quality gate check before any merge.
4. **Morning report polish (bonus)**
   > Improve `src/morning-report.js` to include a short "Night shift in one line" summary and per-cycle table (cycle, probes, flakes found, Tirion result, verify, gate, outcome). Keep the honest "What went wrong" and "Needs you" sections and keep tests passing.
5. **SonarQube cleanup**
   > Run `npm run test:coverage`, inspect any open SonarQube issues on the main branch (or run the scan if configured) and fix them in the smallest safe change with tests. Keep the quality gate green.

After each change run:

```bash
npm test
npm run test:coverage
git add -A && git commit -m "<concise message>"
```

## 4. Using Tirion at runtime

Tirion is also the agent crew's repair engineer: `src/tirion.js` runs `tirion --prompt` headlessly inside the target repo with `--cd <target> --mode build --access workspace --prompt <brief> --format text --prompt-permission-mode allow-and-record --timeout <seconds>`. Check `tirion --help` / `tirion help headless` if you need to adjust flags for your installed version.
