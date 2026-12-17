# Using Tirion to build and extend this project

The hackathon requires the project to be **built with Tirion** (not just call it at runtime), and judging gives 25 points for how central Tirion and SonarQube are to how the project was built. This repo already includes three real feature sessions run with headless Tirion (see [docs/tirion-sessions/](tirion-sessions/)), and you can use the prompts below for further development passes.

## 1. Connect Tirion

```bash
tirion auth login          # API key, ChatGPT or GitHub Copilot (interactive)
# or non-interactive:
tirion auth set <provider> # paste key on stdin, e.g. `tirion auth set anthropic < key.txt`
tirion auth status         # should show a provider with ✓ ok
tirion doctor              # provider section should be ok, not "not configured"
```

### Custom OpenAI-compatible provider (configured on this machine)

Tirion supports a generic `openai_compatible` Provider profile. In `~/.tirion/config/user-settings.toml` this machine uses (no secrets in this file; the key lives in Tirion's protected credential store):

```toml
[provider_profiles.ccgoat]
service = "openai_compatible"
base_url = "https://api.commandcode.ai/provider/v1"
authentication = { primary = { source = "stored", scope = "user", key = "ccgoat" } }

[model_profiles.nightshift_build]
provider_profile = "ccgoat"
base_model = "deepseek/deepseek-v4.1-flash"

[model_profiles.nightshift_utility]
provider_profile = "ccgoat"
base_model = "deepseek/deepseek-v4-flash"

[roles]
build = "nightshift_build"
plan = "nightshift_build"
ask = "nightshift_build"
orchestrate = "nightshift_build"
freehand = "nightshift_build"
utility = "nightshift_utility"
```

Store the key once with `tirion auth set ccgoat < key.txt` (or paste inside `tirion auth login --setup`). Verify with `tirion providers show ccgoat` / `tirion --prompt "Reply OK"`. For a different provider, use its built-in id (`openai`, `anthropic`, `google`, `deepseek`, `openrouter`, `ollama`, ...) instead of the custom profile.

## 2. Official "one prompt" starter (reference)

The hackathon page suggests this prompt for an empty folder:

> Create a new Node.js project for an Omega agent team. Install `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory` from npm (never install anything from the `@omega` scope). Use `github.com/future-agi/omega` as the reference, especially `examples/cookbook/39-crash-safe-workflow` and `examples/cookbook/41-nightly-scheduled-agent`. Build two agents that work together on flaky-test hunting (rerun tests overnight, detect flaky tests, have Tirion fix them, verify and gate with SonarQube). Save their progress to disk so a restarted process picks up from its last saved step, and write a timestamped log of every step to a `runs/` folder. Add a README with setup steps and a `.env.example` file. Plan first, then build, and keep the SonarQube checks passing.

This repo already implements that starter plus a guarded merge/PR, HTML morning report, SonarQube snapshot, preflight checker and tests.

## 3. Tirion sessions already completed here

| Session | Prompt | Outcome | Commit |
| --- | --- | --- | --- |
| `sess_784e61ddf30b543a` | [01-prompt-html-morning-report.md](tirion-sessions/01-prompt-html-morning-report.md) | One-page HTML morning report dashboard, shared report data, escaping, tests | `0a5325b` |
| `sess_ff349a2eb28b2d32` | [02-prompt-sonar-snapshot.md](tirion-sessions/02-prompt-sonar-snapshot.md) | SonarQube Cloud measures snapshot in Markdown + HTML reports, fail-soft client, tests | `2eb9ffa` |
| `sess_6af4029ae006e9ce` | [03-prompt-pr-mode.md](tirion-sessions/03-prompt-pr-mode.md) | Optional PR mode: push verified branch + `gh pr create` after gate OK, rollback on failure, report PR checklist, tests | `b7cb4c5` |

Each session ran `tirion --cd <repo> --mode build --access workspace --quiet --prompt @<prompt file> --format text --prompt-permission-mode allow-and-record --timeout ...`; results were reviewed, independently re-tested and committed.

## 4. Follow-up Tirion prompts

Paste these into Tirion opened in this folder (`tirion` or `tirion --prompt "..."`), one at a time, reviewing and committing each change:

1. **Plan and audit**
   > Plan first, then review this repository against the Night Shift hackathon requirements in `docs/HACKATHON.md`. List gaps in the SonarQube/Tirion/Omega integration and the three highest-impact improvements. Do not edit files in this step.
2. **SonarQube issue queue (Better/Best tier)**
   > Add an Omega tool that fetches open SonarQube issues from `SONAR_HOST_URL/api/issues/search` for the project, filters safe/low-risk ones, and feeds them to the Fixer as an additional triage queue alongside flaky tests. Fail closed if the fetch fails, add unit tests with a mocked fetch, and keep the quality gate check before any merge.
3. **SonarQube cleanup after the first scan**
   > Run `npm run test:coverage`, inspect any open SonarQube issues on the main branch (or ask the user for the issue list) and fix them in the smallest safe change with tests. Keep `npm run preflight` behaviour intact and the quality gate green.
4. **PR-mode polish**
   > Extend PR mode so the guard waits briefly for the PR's CI/SonarQube check on the pushed branch (configurable timeout) before opening the PR or reports that it timed out, keeping the existing fail-closed behaviour and tests.
5. **Morning report polish (bonus)**
   > Add a compact per-cycle table (cycle, probes, flakes found, Tirion result, verify, gate, outcome) to `morning-report.md` and the HTML dashboard, keeping escaping, existing tests, and the honest "What went wrong" / "Needs you" sections.

After each change run:

```bash
npm test
npm run test:coverage
npm run preflight
git add -A && git commit -m "<concise message> (built with Tirion)"
```

Keep the SonarJS recommended rules clean (the project cleared all of them in commit `4226447`) and make sure the GitHub CI + SonarQube scan stay green.

## 5. Using Tirion at runtime

Tirion is also the agent crew's repair engineer: `src/tirion.js` runs `tirion --prompt` headlessly inside the target repo with `--cd <target> --mode build --access workspace --prompt <brief> --format text --prompt-permission-mode allow-and-record --timeout <seconds>` (no `--allow-network`). Check `tirion --help` / `tirion help headless` if you need to adjust flags for your installed version.
