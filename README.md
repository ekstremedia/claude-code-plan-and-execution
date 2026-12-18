# claude-code-plan-and-execution

> [!IMPORTANT]
> **This project will no longer receive updates.** Development has moved to
> [Ape (Agent Plan and Execute)](https://github.com/ekstremedia/ape).
> It keeps the same Claude Code commands and adds support for Codex and Google Antigravity.
>
> [Get started with Ape](https://ekstremedia.github.io/ape/) · [Installation guide](https://ekstremedia.github.io/ape/guide.html#install)

A plan-then-execute workflow for Claude Code: **`/make-plan`** researches and
writes a self-contained plan file with an expensive model, and a cheap
orchestrator executes it, delegating every code change to model-pinned worker
agents and gating the risky phases behind an expensive reviewer.
**`/execute-plan`** runs that orchestrator in a fresh session, phase by phase in
front of you. **`/run-plan`** starts it as a subagent from the session that
wrote the plan, in one command.

The point is not saving money. It is that a big model doing grep, running test
suites, and sequencing checkboxes is a big model not doing the thing it is good
at — and a plan that lives only in a conversation dies with that conversation.

Tested against Claude Code **2.1.220**; the transcript tooling and the doctor's
checks re-verified on **2.1.238**. The model-pin drop described below was
measured on **2.1.239**, **2.1.251** and **2.1.259**; the foreground switch that
prevents it, the worker status line and `maxTurns` were measured on
**2.1.322**; that a skill's tool restriction reaches the workers it delegates
to, on **2.1.322** through **2.1.333**; the forked route — `/run-plan`, its
orchestrator's pin and the restriction that stays on the orchestrator — in
interactive sessions on **2.1.334**, a six-phase plan on a real project among
them; the run log, a mod loaded from the skill's own folder, on **2.1.335**.
Command names and model aliases drift; the structure is the durable part.

---

## Install

These instructions are for the legacy Claude Code workflow. For new installations,
use [Ape](https://ekstremedia.github.io/ape/guide.html#install).

**As a plugin** — one line, but see the caveat below:

```
/plugin marketplace add ekstremedia/claude-code-plan-and-execution
/plugin install plan-and-execute
```

Commands become `/plan-and-execute:make-plan`, `/plan-and-execute:execute-plan`
and `/plan-and-execute:run-plan`.

**Into a project** — copies the files into `.claude/`, where you can edit them:

```bash
git clone https://github.com/ekstremedia/claude-code-plan-and-execution
./claude-code-plan-and-execution/install.sh /path/to/your/project
```

`install.sh` never edits the project's `.claude/settings.json`, and one entry
there is not optional: `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` under `env`.
The installer prints it, with the optional worker status line, when it
finishes; `templates/settings.snippet.json` has both, annotated. Then run
`scripts/doctor.sh /path/to/your/project` — it asserts the setup is wired,
every silently-breaking misconfiguration it can check, as PASS/FAIL lines
instead of prose.

Later: `--update` pulls upstream changes in without touching the two adapted
worker agents, and `--uninstall` removes exactly what install placed. Run the
doctor again after either.

> **The plugin path is the weaker of the two.** Claude Code ignores
> `permissionMode`, `hooks`, and `mcpServers` in plugin-packaged agents. The two
> read-only agents — `planning-researcher` and `plan-reviewer` — rely on
> `permissionMode: plan` to be *unable* to write. Installed as a plugin they are
> only instructed not to write. `/run-plan` loses its fence the same way: a
> forked skill's `agent:` line does not resolve to a plugin's namespaced agent,
> so its orchestrator runs as `general-purpose`, with `Write` (measured on
> 2.1.334). Use `install.sh` if that distinction matters to you.

**Pick one path per project.** Plugin agents are namespaced
(`plan-and-execute:plan-reviewer`), so they do not shadow a project's own copies
— both load under different names, and the orchestrator may reach for the
unenforced one. If a project is installed with `install.sh`, keep the plugin
disabled there.

Then adapt the two worker agents: both carry a `<!-- PROJECT: -->` marker naming
what to replace.

---

## Use

```
/make-plan RefreshTokens fix sessions surviving password change
```

Opus researches (via a cheap read-only researcher), verifies the decisive
evidence itself, and writes `plans/RefreshTokens.md` — metadata, phases, risk
levels, acceptance criteria. It ends by telling you the next command.

Run it with **plan mode off**. Plan mode injects its own workflow, which outranks
the skill: research gets forced onto `Explore` at planner rates and the plan is
written outside the repository. `/make-plan` replaces plan mode rather than
composing with it, and refuses to run inside it.

Then execute the plan, one of two ways. Both need
`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` in `.claude/settings.json` `env`.

Neither route commits unless you asked. Ask while planning and `/make-plan`
writes a `Commits:` line into the plan, which both routes follow; or say it
when you start the run (`/run-plan plans/RefreshTokens.md commit per phase`),
which wins where the two differ.

### From the planning session: `/run-plan`

```
/run-plan plans/RefreshTokens.md
```

No `/clear` and no `/model`. The skill is a forked one (`context: fork`), so
Claude Code starts the orchestrator as a subagent with its own context, on
Sonnet at `medium`. That pin belongs to the subagent: it holds for the whole
run, whatever the session is set to, and the planning session's model makes no
request while the run is going.

While it runs, the chat is told each handoff as it happens: who got which
phase and the opening of the brief, how long the worker took and the first
line of its report, each finding's heading and each ruling from a review, the
commands the orchestrator runs itself, and the record it writes under a phase
as it checks it off. The lines are dim, in order, and cost nothing: no model
reads them.

```text
⏺ run-plan: 14m · phase 2 of 6 · → implementer · rotation
⏺ run-plan:     brief: Implement phase 2 of plans/RefreshTokens.md. Goal: a stolen refresh token stops working …
⏺ run-plan: 20m · phase 2 of 6 · ← implementer back after 5m45s
⏺ run-plan:     A used refresh token is rejected and a new one is issued; 14 tests pass.
⏺ run-plan:     Out of scope: tokens issued before this phase have no family id.
⏺ run-plan: 20m · phase 2 of 6 · orchestrator: The plan can be read both ways on the old tokens. Asking plan-reviewer to rule.
⏺ run-plan: 20m · phase 2 of 6 · → plan-reviewer · rotation
⏺ run-plan: 23m · phase 2 of 6 · ← plan-reviewer back after 3m10s
⏺ run-plan:     6 findings: 1 medium, 5 low. 1 ruling. Nothing blocks the phase.
⏺ run-plan:     1. A token issued before the deploy cannot be rotated (medium, high confidence)
⏺ run-plan:     Ruling: give each old token a family of its own. The goal says no user is logged out by the deploy.
⏺ run-plan: 31m · phase 2 of 6 · ✔ 2 rotation · 16m40s · reviewed: 6 findings, 1 ruled
⏺ run-plan:     - [x] Status: done 2026-12-03, 17m. A reused token is rejected and its family stays.
⏺ run-plan:     - Ruled by plan-reviewer: old tokens get a family of their own. Not taken: revoke them at deploy.
⏺ run-plan: 32m · phase 2 of 6 · orchestrator: Commit phase 2 · 4c1d9e0
```

Two more places hold where the run stands. The line under the prompt says the
phase, the clock, and what the working agent last said. The band above the
prompt holds the last phases finished and the handoffs of the open one.

All of it comes from a small mod in the skill's own folder
(`skills/run-plan/hooks/register.ts`). Claude Code loads it from
`.claude/skills/run-plan/` with the skill when a session starts; there is
nothing to install or enable, and a session already open needs a restart to
see it. It listens to the forked run, which otherwise leaves the session's
transcript empty until it returns. It only observes, and it leans on what a
run cannot skip: workers starting and reporting, the orchestrator's own
commands, the plan file being edited. What only the orchestrator knows is what
it made of a report, so the mod hands it one reminder with each report to say
that in a line, the way the harness reminds a quiet session.

**A message you type while a run is going is not read by the run.** It waits
until the run ends, and then your session answers it, on the session's model,
with none of the delegation above. An instruction for the run goes in the
command, `/run-plan <plan-file> <instruction>`, or into the plan.

Each worker's row under the prompt opens with the same position
(`Review 3/6: …`), `ctrl+o` opens the orchestrator's full transcript, and a
worker's permission prompt comes through labelled with the agent that asks.
`Esc` stops the run, and sending the command again continues at the first
unchecked phase: that is the way in when a line in the log is one you want to
overrule. When the run ends you get one report: what the reviewer decided in
your place, a row per phase, the final gate's results, the findings it
declined.

A phone connected through Remote Control was measured before the run log
existed, and showed a count of running tasks, then the report
([Gotchas](https://ekstremedia.github.io/claude-code-plan-and-execution/gotchas#a-forked-skill-is-a-subagent-and-its-rules-are-a-subagents)).
Nothing the orchestrator sends reaches it either: a push notification
requested from a forked skill did not arrive on the phone, where the same
request from the session did. When the run ends or stops the orchestrator
sends one notification, which reaches the desktop unless you are at the
terminal. The run log's lines do not reach the phone either: on 2.1.335 a
phone connected to a run two hours long showed an empty page throughout.
To read a run from a phone as it goes, use `/execute-plan`: it runs in the
session, and the session's messages are what the phone shows.

What you give up is steering. The orchestrator cannot ask you a question, and a
message you type is held until it has finished. A scope question the plan does
not answer goes to the Opus reviewer instead of being settled by the
orchestrator. The reviewer either rules on it, in which case the run goes on
and the ruling is in the plan file and in the report for you to overrule, or
says it is yours. Then the run stops with the question in the plan file and as
its report, and `/run-plan plans/RefreshTokens.md <your answer>` goes on from
the first unchecked phase. Each phase's changes are written into the plan file
as the phase is checked off, so `Esc` mid-run loses nothing that was finished:
the command comes back in the prompt, and running it again continues.

Afterwards you are still in the planning session, on the planner's model, with
the planning conversation and the report in context. `/clear` before doing
other work there.

### In a fresh session: `/execute-plan`

```
# new session — set the session model and effort, not just the skill's:
#   /model sonnet  and  /effort medium
#   or start it as: claude --model sonnet --effort medium
/execute-plan plans/RefreshTokens.md
```

The session settings matter because a skill's `model:` and `effort:` frontmatter
applies for the current turn only: from the first subagent-completion
notification onward, the run continues on whatever the session is set to. The
env setting is what keeps delegations in the foreground so that notification
never comes. `CLAUDE_CODE_EFFORT_LEVEL` must be unset: it overrides `/effort`,
`--effort`, settings and frontmatter alike. See
[Four things that break it](#four-things-that-break-it).

Sonnet orchestrates: builds a phase packet, delegates to `implementer`, and
has every line of the phase read by someone other than the worker that wrote
it: the Opus reviewer on a `Risk: high` phase, the orchestrator itself on the
rest, new untracked files included. It shows you what the phase changed, sends
findings back rather than fixing them itself, reads each fix round, and runs a
final integration check over the accumulated change set. If execution recorded
deviations, it closes with a short retro suggesting which of them belong in
`CLAUDE.md` or a `bin/` wrapper — suggestions only; the user decides.

Steering mid-run works normally on this route — *"redo phase 3, the overlay
change missed the trip filter"* is picked up as a follow-up delegation. A typed
message does end the skill's turn, so from there the run is on the session's
model and effort: the other reason to set them first.

### Seeing what the workers do

A worker's activity stays inside the worker: Claude Code shows one row per
running subagent under the prompt and nothing of what it reads, edits or runs,
and no setting streams that into the chat. Two things here close most of the
gap.

**In the chat, per phase.** Before anything else happens the orchestrator lists
what the phase changed — every changed file with its `git diff --stat` line,
every new file with its line count, each check the worker ran, and its
verdict. Under `/run-plan` that list goes into the plan file under the phase
and into the run log in the chat, and the report at the end carries one row per
phase.

**Under the prompt, live.** `scripts/subagent-statusline.py` rewrites each
worker's row from the worker's own transcript, every few seconds:

```text
implementer · Phase 2: scan reader · edit app/Ai/ScanLineParser.php · 9 files changed · test-php ok · 41.2k tok · 12m
```

It is optional: nothing changes until a project adds the `subagentStatusLine`
entry from `templates/settings.snippet.json`. Claude Code 2.1.335 says at
startup that `subagentStatusLine` is deprecated in favor of mods and will stop
working in a future release; it still drew the rows there. `install.sh` places the script. The plugin path does not ship it: whether a
plugin's own settings can point a command at a plugin file is not documented,
and it has not been measured here.

Both worker agents are told to change files with `Edit` and `Write`. Measured
across fourteen implementer runs, that was the exception: two `Edit` calls
against some nine hundred `Bash` calls, with the files rewritten from heredocs
and scripts. Those show you a command, not a change — in the row and in the
worker's own transcript alike.

Eleven of those fourteen had no `Write` to call: until 0.3.2 the skill withheld
it from the orchestrator, and a skill's `disallowed-tools` reaches every worker
it delegates to
([Gotchas](https://ekstremedia.github.io/claude-code-plan-and-execution/gotchas#a-skills-disallowed-tools-reaches-every-worker)).
With it back, thirteen implementer runs on 2.1.333 made 102 `Write` calls and
2 `Edit` calls against 1,180 `Bash` calls: new files arrive as diffs now, and
`Edit` is still the exception. If you installed before 0.3.2, run `install.sh --update` —
the doctor fails on the old skill.

---

## When to use it

The full workflow is not the default for every task. A fresh subagent starts with
cold context, so orchestrator → implementer → orchestrator-reads-the-diff can pay
twice to read the same problem. Isolation earns its cost when output is
voluminous, the run is long, or the phases are independent.

| Work | Workflow |
|---|---|
| Small, deterministic edit | Sonnet directly; batched Haiku for mechanical sets |
| Normal feature, clear multi-file bug | Sonnet directly, optionally one closing review |
| Long-running or context-heavy feature | `/make-plan` → `/run-plan` or `/execute-plan` |
| Migration, auth, security, public API, AI integration | Opus plan → `/execute-plan` → review gates, where you can steer |
| Genuinely open-ended architecture | Fable plan → same execution path |
| Plan turns out to be wrong | Stop, fix the plan with the big model, record the deviation, resume |

---

## What is in here

| Path | Role | Model |
|---|---|---|
| `skills/make-plan/` | Planner. Research budget, plan-file contract, handoff. | `opus` |
| `skills/execute-plan/` | Orchestrator. Delegates, reviews, gates, integrates. | `sonnet` |
| `skills/run-plan/` | The same orchestrator, forked into a subagent from the planning session. Its procedure is `execute-plan`'s file. | `sonnet` |
| `skills/run-plan/hooks/` | The run log: a mod that copies what the forked run writes into the chat, as it is written. |  |
| `hooks/hooks.json` | Names the same mod for the plugin path, where a skill's folder is not searched for one. |  |
| `agents/plan-orchestrator.md` | The agent `/run-plan` forks onto. Withholds `Write` from the orchestrator alone. | `sonnet` |
| `agents/planning-researcher.md` | Read-only breadth search during planning. | `sonnet` |
| `agents/implementer.md` | Writes the code and the tests, one phase at a time. | `sonnet` |
| `agents/quick-implementer.md` | Mechanical, exactly-specified work. Refuses judgment. | `haiku` |
| `agents/plan-reviewer.md` | Read-only risk gate over the real changes. Rules on a scope question the plan leaves open. | `opus` |
| `templates/PLAN-TEMPLATE.md` | The plan-file contract. |  |
| `templates/CLAUDE.md.snippet.md` | Two lines to paste into the project. |  |
| `templates/settings.snippet.json` | The foreground switch, the worker status line, `plansDirectory`, permissions. |  |
| `templates/bin/test-example.sh` | The test-wrapper convention. |  |
| `scripts/verify-models.py` | Proves from a transcript which model actually ran, and where the tokens went. |  |
| `scripts/doctor.sh` | Asserts an install is wired — the checkable gotchas as PASS/FAIL. |  |
| `scripts/subagent-statusline.py` | Shows what each running worker is doing, in its row under the prompt. |  |

Workers are **subagents**, not skills, because they need isolated context as well
as a model pin: verbose test output and file reads stay inside the worker, and
only a short report crosses back.

---

## Verifying the tiering

The authoritative record of what a skill invocation was pinned to is the
`command_permissions` attachment the harness writes at invocation.
`scripts/verify-models.py` extracts it:

```bash
python3 scripts/verify-models.py                 # sweep ~/.claude/projects/
python3 scripts/verify-models.py SESSION.jsonl   # one transcript
```

```
=== 53df59da  /home/terje/projects/huskeapp  2026-07-28T11:59
  skill invocations (command_permissions — authoritative):
    12:02  model=claude-opus-5
           allowedTools=Read, Glob, Grep, Bash, Write, Agent
  delegations: Explore x3
  WARNING: Explore x3 inherits the session model — a research delegation here
           bypasses planning-researcher and runs at planner rates
  message.model (version-dependent, NOT the pin record): claude-opus-5 x36
```

A skill that declares no `model:` logs no `model` key at all, so the key's
presence is itself the proof the pin was applied. Standard library only, no `jq`.

The `model` field on an assistant message answers a different question, and what
it answers has changed between versions. On 2.1.220–2.1.239 it recorded the
session's configured model throughout — a Fable session logged `claude-fable-5`
for turns a `model: sonnet` skill was executing. On 2.1.259 it recorded the
*effective* model: an Opus session logged `claude-sonnet-5` for the
`/execute-plan` turn, then `claude-opus-5` once the pin dropped. So do not read
it as the pin record on any version; `command_permissions` is that record.

The reliable per-record signal is the top-level **`effort`** field, which is
present on every assistant record and moved in all three runs measured here. The
script watches it, and reports where a pin was lost:

```text
=== a305ab92  /home/terje/projects/huskeapp  2026-09-06T17:20
  skill invocations (command_permissions — authoritative):
    17:20  model=claude-sonnet-5
           allowedTools=<none pre-approved>
  delegations: implementer x7, plan-reviewer x1
  task-notifications: 9 (each one starts a new turn)
  WARNING: effort medium→xhigh (model claude-sonnet-5→claude-opus-5) at 17:28
           following a task-notification — the skill pin was dropped; the rest
           of the run ran at the session model/effort
```

That is the 2.1.259 run: `/execute-plan` was invoked in an Opus session, held
`sonnet`/`medium` for its own turn, and ran everything after the first
implementer completion on Opus at `xhigh`. It then cascaded — the now-Opus
orchestrator passed `model: opus` explicitly on all seven `implementer`
delegations, which overrides the agent's own `model: sonnet`, so the worker
transcripts record `claude-opus-5` too.

The same script sums token usage per tier: the main thread from the session
transcript, each worker from its own transcript under `<session>/subagents/`,
grouped by the `agentType` its `.meta.json` records. A real `/execute-plan` run,
measured on 2.1.238:

```text
  tokens (usage records, deduped by message id; out includes thinking):
    main thread            out   39.6k   in     138   cache-read    9.7M   cache-new  258.2k
    implementer x2         out   71.9k   in     284   cache-read     19M   cache-new  548.6k   [claude-sonnet-5]
    plan-reviewer x3       out   54.2k   in     142   cache-read    5.3M   cache-new  289.6k   [claude-opus-5]
    quick-implementer x3   out   22.8k   in     774   cache-read    5.1M   cache-new  200.1k   [claude-haiku-4-5-20251001]
    worker share of output tokens: 79%
```

Each worker's `.meta.json` also records whether it ran in the foreground or the
background. The script prints the tally — `worker request shape (meta.json):
foreground x12` — and warns when one of this workflow's agents was
backgrounded.

A `/run-plan` run leaves no `command_permissions` record. The main transcript
holds the typed command and the report, and the orchestrator is a subagent
transcript whose first record is the skill's text. The script reads its model,
effort and delegations from there. A two-phase run on 2.1.334, started from an
Opus session:

```text
  skill invocations: none
  forked skill runs (subagent transcript — the pin is the subagent's own):
    /run-plan as plan-orchestrator  model=claude-sonnet-5-5  effort=medium
  delegations from /run-plan: implementer x2, plan-reviewer x1
  worker request shape (meta.json): foreground x4
  tokens (usage records, deduped by message id; out includes thinking):
    main thread                        out       0   in       0   cache-read       0   cache-new       0
    plan-orchestrator ← /run-plan x1   out    4.3k   in      22   cache-read  410.4k   cache-new   46.2k   [claude-sonnet-5-5]
    implementer x2                     out    2.7k   in      24   cache-read  357.0k   cache-new   28.2k   [claude-sonnet-5-5]
    plan-reviewer x1                   out    2.1k   in       6   cache-read   11.7k   cache-new    7.2k   [claude-opus-5-5]
    worker share of output tokens: 53%
```

The main thread's zeros are the point: the Opus session spent nothing on the
run. The script warns when `/run-plan` ran as anything but `plan-orchestrator`,
which is what a plugin install or a missing agent file produces.

A six-phase plan on a real project, same version, 95 minutes from the command
to the report:

```text
    /run-plan as plan-orchestrator  model=claude-sonnet-5-5  effort=medium
  delegations from /run-plan: implementer x7, plan-reviewer x4
  worker request shape (meta.json): foreground x12
    main thread                        out       0   in       0   cache-read       0   cache-new       0
    plan-orchestrator ← /run-plan x1   out   29.7k   in      94   cache-read    3.0M   cache-new  961.2k   [claude-sonnet-5-5]
    implementer x7                     out  325.2k   in     872   cache-read     77M   cache-new    1.6M   [claude-sonnet-5-5]
    plan-reviewer x4                   out   78.3k   in     184   cache-read    7.7M   cache-new  438.9k   [claude-opus-5-5]
    worker share of output tokens: 93%
```

The orchestrator's context was 72k tokens once it had read the skill and the
plan and about 170k at the end: roughly 20k for a phase that went to review, 9k
for one that did not. Its `cache-new` is several times that final size. A
worker that runs longer than the prompt cache lives sends the orchestrator's
whole context through at the cache-write rate when it returns, so what the
orchestrator holds is paid for again after every long delegation.

79% of what the run wrote came out of the workers, on their pinned models. The
bracketed model is read from the worker's own transcript, and there it does
reflect the pin: this session was configured on Sonnet, yet the reviewer's
transcript records `claude-opus-5` and the quick-implementer's records Haiku —
each worker's "session" is its own run, so the configured model *is* the
frontmatter pin. Usage on a streamed message grows across its transcript
records, so the script keeps only the last record per message id — summing them
raw would count most messages several times over.

---

## Four things that break it

**A backgrounded delegation drops the skill's model and effort pin.** Skill
frontmatter applies for the current turn only. Every subagent completion now
arrives as a system-generated notification that starts a *new* turn — on the
session model, at the session effort, with no user input in between. Measured in
three `/execute-plan` runs: the `effort` field on assistant records flips from
the skill's `medium` to the session's `xhigh` at the first notification
(2.1.239, 2.1.251, 2.1.259), and on 2.1.259 `message.model` went
`claude-sonnet-5` → `claude-opus-5` with it, at 17:28:44. Since 2.1.232 an
interactive session runs every subagent in the background, and neither the
Agent tool nor agent frontmatter can ask for the foreground; the one documented
switch is `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` in the project's settings
`env`, which `scripts/doctor.sh` checks for. Measured with it set, on 2.1.322:
two `/execute-plan` runs, 20 delegations between them, zero task-notifications,
and every main-thread record at the skill's `medium` on `claude-sonnet-5-5`.
One-line check for the reader: no delegation answers "Async agent launched
successfully", and `scripts/verify-models.py` reports zero task-notifications
and `foreground` for every worker.

`/run-plan` needs the same switch for a different reason. Its pin cannot drop,
but without the switch its orchestrator's first worker is backgrounded, the
orchestrator reports that it is waiting, and that report ends its run. The
worker's result then arrives in the planning session, on that session's model
(measured on 2.1.334).

**`CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`** makes Claude Code ignore every agent's
`model:` frontmatter, which collapses the whole tiering onto one model,
silently. Do not set it. `CLAUDE_CODE_SUBAGENT_MODEL` on its own is only a
default for agents with no pin since 2.1.251; before that it did the same
damage alone.

**A long `CLAUDE.md` orchestration block.** `CLAUDE.md` is loaded in every session
*and* inherited by every custom subagent. The procedure belongs in the skill,
which is not loaded until you invoke it. `templates/CLAUDE.md.snippet.md` is two
lines for exactly this reason.

**Raw test commands in agent prompts.** Put them behind `bin/test-<lang>`
wrappers that require an explicit target, pin the environment, preserve the exit
code, and print a summary instead of the full log. This shortens both worker
prompts, removes command drift, and keeps test output out of context. See
`templates/bin/test-example.sh`.

---

## Composing with other skill packs

This is three skills and five agents, not a skill collection. Where a project also
has one installed — [mattpocock/skills](https://github.com/mattpocock/skills) is
the one this was written against — the two compose without either depending on
the other: `/make-plan` reads `CONTEXT.md` and `docs/adr/` where they exist,
`/execute-plan` names a `tdd` skill in the phase packet where one is installed,
and `plan-reviewer` stays the only reviewer inside the loop. Every reference is
conditional; uninstalling the pack changes nothing here. The reasoning, and the
stage-by-stage map of where the two meet, is on the
[composing page](https://ekstremedia.github.io/claude-code-plan-and-execution/composing).

---

## Documentation

Full rationale, the Opus 5 / Sonnet 5 prompting notes, the `/advisor` question,
and the gotchas list:

**<https://ekstremedia.github.io/claude-code-plan-and-execution/>**

Or read `docs/` in this repository. For agents:
[`llms.txt`](https://ekstremedia.github.io/claude-code-plan-and-execution/llms.txt)
indexes every page and workflow file as raw fetchable markdown.

## License

MIT.
