---
title: Design
description: Six roles, the phase packet, the git discipline that closes a real review hole — and when not to use any of this.
---

# Design


## Six roles

The original version of this setup called it five. It listed six.

| Role | Where it lives | Model | Why it exists |
|---|---|---|---|
| **Planner** | `skills/make-plan` | opus (fable when the design is genuinely open) | Synthesis: architecture, phase design, risk, resolving competing approaches |
| **Planning researcher** | `agents/planning-researcher.md` | sonnet | Breadth-first codebase search, so the planner is not paying planner rates to grep |
| **Orchestrator** | `skills/execute-plan`, or `skills/run-plan` forked onto `agents/plan-orchestrator.md` | sonnet | Sequencing, delegating, reviewing, filtering findings |
| **Implementer** | `agents/implementer.md` | sonnet | Writes the code and the tests. Most tokens go here |
| **Quick implementer** | `agents/quick-implementer.md` | haiku | Mechanical, exactly-specified work. Refuses anything else |
| **Reviewer** | `agents/plan-reviewer.md` | opus | Read-only gate at risk points and at the end, and the tier that rules on a scope question the plan leaves open |

"Most tokens go here" is measured, not assumed: on a real `/execute-plan` run
(2.1.238), **79% of output tokens came out of the workers**, on their pinned
models — `scripts/verify-models.py` prints the per-tier split from the
transcripts, deduped and grouped by each worker's recorded `agentType`.

## Why subagents and not skills for the workers

Skills can set `model:` for the turn — literally for the turn, which is its own
trap, see [Gotchas](gotchas.md) — and can even fork into a subagent with
`context: fork`, which is how `/run-plan` starts the orchestrator. But workers need **isolated context** as much as they need a
model pin: verbose test output, file reads, and failed attempts stay inside the
worker, and only a short report crosses back. Subagents give both. That isolation
is the entire reason a long implementation phase does not swamp the
orchestrator's context.

The corollary is that "report concisely" in the worker prompts is a live
constraint, not boilerplate. If workers write long reports the isolation buys
nothing.

The workers carry no `tools:` allowlist. They do the work the main session would
otherwise do, so they need the tools it has, and the MCP servers a project
connects (docs, database, tracker) are named per project and cannot be listed
here. Restriction lives in the read-only agents, which keep theirs. See
[Gotchas](gotchas.md#a-tools-allowlist-hides-every-mcp-server).

## Why the plan is a file

A plan held in a conversation dies with that conversation, and survives
compaction only by luck. On disk it can be executed in a fresh session, or by a
subagent, that never loads the planning transcript — cheaper, and cleaner,
because the executor sees requirements instead of the deliberation that produced
them.

That only works if the plan is genuinely self-contained, which is what the
[plan-file contract](https://github.com/ekstremedia/claude-code-plan-and-execution/blob/main/templates/PLAN-TEMPLATE.md)
enforces: base commit, goal, success criteria, non-goals, constraints, global
verification commands, and per phase a risk level, verified evidence, required
behaviour, and "done when".

Claude Code's own plan mode also persists to disk now. The `plansDirectory`
setting — *"Custom directory for plan files, relative to project root. If not
set, defaults to `~/.claude/plans/`"* — points it at the repository. Set it to
`plans` and Shift+Tab plan mode writes to the same place `/make-plan` does.
`/make-plan` still earns its keep by controlling the filename, scoping research
delegation to one per independent area, and filling the contract.

They are alternatives, though, not layers. Plan mode injects its own workflow,
and that injection outranks a skill body: research gets forced onto `Explore`,
which inherits the session model, and writes are fenced to the harness's own plan
path. Run `/make-plan` from plan mode and you get a plan outside the repository
produced by an expensive model doing its own grepping — the two failures this
whole design exists to prevent, at once. So `/make-plan` checks and refuses. See
[Gotchas](gotchas.md).

## Two ways to run the orchestrator

The orchestrator is one procedure with two entry points. The difference between
them is where it runs.

| | `/execute-plan` | `/run-plan` |
|---|---|---|
| Where the orchestrator runs | The session itself | A subagent the skill forks (`context: fork`) |
| How it gets a clean context | A fresh session, or `/clear` | The fork: it never sees the conversation |
| What decides its model and effort | The skill's pin for one turn, then the session's settings | The subagent's own pin, for the whole run |
| What you see while it runs | Every message, and each phase's changes as they land | The run log, told in the chat by the skill's mod: each handoff with the brief's opening, each report's first line with its findings and rulings, the orchestrator's own commands, the record under each phase |
| What a phone on Remote Control shows | The same messages | A count of running tasks, then the report |
| Questions and steering | It can ask, and a typed message redirects it | Neither. The reviewer rules on a question the plan leaves open, or the run stops with the question as its report |
| `Write` withheld from the orchestrator | No: a skill's restriction reaches the workers too | Yes, by the agent's `disallowedTools`, on a local install |
| Cost to the planning session | None; it is another session | None while it runs; the report lands in its context |

`/run-plan` exists because the left column's ritual — clear, set the model, set
the effort, then run — is three steps whose only purpose is to produce what a
subagent has by construction. `/execute-plan` stays because a subagent cannot be
talked to. On a plan with open edges, being asked a question and being able to
redirect with a sentence is worth the ritual.

The procedure has one home. `run-plan`'s text tells its orchestrator to read
`execute-plan`'s file and follow it, without the section about being the
session, and with the few rules that change when nobody can be asked and the
terminal keeps one message: a line of the orchestrator's own reading above
every delegation, the per-phase record in the plan file, a scope question put
to the reviewer, and a second run that continues from the first unchecked
phase. Lint
fails if that pointer or the heading it names goes missing, and the doctor fails
on an install where the two skills are out of step. The measurements behind
every row are in
[Gotchas](gotchas.md#a-forked-skill-is-a-subagent-and-its-rules-are-a-subagents).

## The phase packet

The orchestrator does not hand a worker the whole plan, and does not hand it the
phase alone.

Whole plan: the worker re-reads phases 1–4 to implement phase 5, every time.

Phase alone: the worker satisfies the phase and breaks the product, because it
cannot see what the phase is *for*. This is the flaw in the obvious
token-saving advice.

The packet is the middle: overall goal, the success criteria this phase serves,
the phase verbatim, the constraints and non-goals that bind it, dependencies and
deviations from earlier phases, files renamed and APIs changed so far, and the
pre-existing dirty files it must not touch. The orchestrator decides what is
relevant — that is what an orchestrator is for.

## The git discipline

This closes a real hole rather than optimising anything.

`git diff` compares the working tree against the index, so it shows **nothing**
for staged changes and **nothing** for untracked files. An orchestrator told to
"read the actual diff" can therefore approve a phase without ever seeing the new
migration, the new component, or the new test file it added.

So: record `git status --short` before the phase, record it again after, and use
the difference to find every file the phase touched. Review tracked changes with
`git diff HEAD -- <files>`. Read every new untracked file directly. Ignore the
orchestrator's own plan-file status edits. The reviewer gets the same list,
including the untracked files, because it has the same blind spot.

Who reads is assigned per phase, because "read the diff" on its own gets
sampled. On a six-phase run of a real plan the orchestrator read two of six new
files in one phase and nothing at all in two others. The reviewer covered
those; in the two phases that had no reviewer, most of the change was read by
nobody but its author, and the fix rounds after each review were checked off
within seconds of the implementer's report. So every line has a named reader
before the phase is checked off: the reviewer on a phase that goes to it, where
the orchestrator checks scope from the file list; the orchestrator on every
other phase, in full. A fix round is the orchestrator's either way. It stages
the phase's files before it sends findings back, so `git diff` afterwards shows
that round alone, and it matches every finding to a hunk it has read.

## A question the plan does not answer

On the same run a reviewer found a case the plan's recorded decisions did not
cover and said to escalate. The orchestrator picked the safer option itself and
logged it as one deviation among seven. The choice was defensible and made at
the wrong tier: scope is the planner's call, and the orchestrator is the
cheapest model in the run.

Under `/execute-plan` it asks you. Under `/run-plan` nobody can be asked, and
stopping a ninety-minute run for every gap is its own cost, so the question
goes up a tier. `plan-reviewer` rules on it where the plan's goal and recorded
decisions support one option, or failing that takes the one that fails closed
and is cheap to undo; it hands the question to you when the choice would change
a decision the plan records as yours, its goal, a success criterion or a
non-goal. A ruling is written under the phase with the option not taken and
listed in the final report ahead of the phases, so it is yours to overrule. A
question that is yours stops the run, as before.

## The final integration gate

Per-phase review is not enough: a phase can pass in isolation while the
combination fails. After the last phase, the orchestrator runs the plan's global
verification commands against the accumulated tree, then one reviewer pass over
the whole change set — including every newly created file — against the goal,
the success criteria, and the non-goals. Findings route back, affected checks
re-run, and only then is it done.

Then one more thing, cheap because the material is already collected: if the
run recorded deviations or consciously declined findings, the orchestrator
closes with a one-line-each retro on the ones that carry durable repository
knowledge — a plan assumption the codebase contradicted, a missing test
wrapper, a convention no document states — and names where each belongs:
`CLAUDE.md`, a `bin/` wrapper, the plan template. Suggestions only; the
orchestrator creates no files, and the user decides what gets recorded. The
deviation log preserves *what happened*; the retro is for the subset that
should change what the **next** session reads before it starts.

## Coverage lives in the reviewer, filtering lives in the orchestrator

The reviewer reports every plausible finding in its categories, tagged with a
severity and a confidence, and filters nothing. The orchestrator decides what
matters, routes those back, and records in the plan file anything it consciously
declines.

This split exists because a severity filter inside the reviewer reads as an
instruction to withhold, and current models follow it literally: they investigate
just as hard, find the bug, and decline to mention it. Precision goes up,
recall goes down, and real defects vanish silently. See
[Prompting](prompting.md).

The reviewer is also told **not to write the fix** — file, symbol, evidence,
impact, smallest conceptual correction. Two reasons: an expensive model producing
patch text is expensive output for work the cheap model is about to do anyway,
and a pasted patch collapses the role split that makes the review independent.

## What the orchestrator is actually prevented from doing

Under `/execute-plan`: nothing, by the harness. "The orchestrator writes no
code" is an instruction, and this section exists because for a while it read as
half a guarantee. Under `/run-plan` from a local install: `Write` and
`NotebookEdit`, and the end of this section says why that route can do what the
other cannot.

Up to 0.3.1 the skill carried `disallowed-tools: Write, NotebookEdit`, so the
orchestrator could not create a file with `Write`. The restriction did not stop
at the orchestrator. A skill's `disallowed-tools` takes the tool out of the pool
for as long as the skill is active, and every subagent spawned in that time
inherits the smaller pool: the implementers had no `Write` either. Frontmatter
has no way to say "the main thread only", so the fence around the orchestrator
was a fence around the tier whose job is creating files. The measurements are in
[Gotchas](gotchas.md#a-skills-disallowed-tools-reaches-every-worker).

It was also a weaker fence than it read as. The orchestrator kept `Bash`, which
creates a file as readily as `Write` does, and `Edit`, because the plan file
needs editing for phase status and deviations and frontmatter cannot scope a
tool to one path.

So the skill withholds nothing, and "the plan file only" is a rule the
orchestrator holds itself to. If you need it enforced rather than instructed, a
`PreToolUse` hook in the skill's `hooks:` frontmatter is the instrument. It can
refuse a call by path, which `disallowed-tools` cannot, and a hook's input
carries an `agent_id` when the call comes from a subagent
([hooks docs](https://code.claude.com/docs/en/hooks.md)), which is what would let
it refuse the orchestrator and pass a worker. That is the documentation, not a
measurement: check it in a transcript before relying on it, along with two
things this repository has not verified — whether a plugin-packaged skill keeps
its hooks, and how long a skill's hook stays registered after the run is over.

`allowed-tools` is not the stronger option either, because in a skill it is not
an allowlist. It pre-approves the tools it names for the turn and restricts
nothing — see
[Gotchas](gotchas.md#a-skills-allowed-tools-is-a-grant-not-a-fence).

`/run-plan` gets the scoping the skill could not have. Its orchestrator is a
subagent, and a subagent has an agent file. `disallowedTools: Write,
NotebookEdit` in `agents/plan-orchestrator.md` takes both tools from the
orchestrator and from nobody else: measured on 2.1.334, the orchestrator had
neither and could not load them, and the worker it delegated to created its file
with `Write`. It is the same partial fence as before in what it covers — the
orchestrator keeps `Edit` for the plan file and `Bash` for diffs, and either can
change a file — but it no longer costs the workers anything. It holds on a local
install only. From the plugin the skill's `agent:` line does not resolve and the
orchestrator runs as `general-purpose`, instructed and unfenced
([Gotchas](gotchas.md#a-forked-skill-is-a-subagent-and-its-rules-are-a-subagents)).

## What the user sees of a worker

Isolation cuts both ways. The verbose middle of a phase stays out of the
orchestrator's context, and by the same mechanism out of the user's view: the
main chat shows one row per running worker, and no setting streams a worker's
tool calls into it. A phase can run for forty minutes behind a name and a
token count.

Two things put the work back in view without giving up the isolation. The
orchestrator, once the phase has its reader, lists what changed — each changed
file with its `git diff --stat` line, each new file with its line count, each
check and its result, its verdict — so the change set reaches the chat once
per phase, from the tier that has just verified it rather than from the
worker's own account. And `scripts/subagent-statusline.py` rewrites each
worker's row from the worker's transcript every few seconds: current action,
files changed, last check. That half is optional and off until a project adds
the `subagentStatusLine` entry to its settings, and only the `install.sh` path
places the script — the plugin does not ship it. Claude Code 2.1.335 calls
that setting deprecated in favor of mods; the rows were still drawn there.

Both lean on the workers changing files with `Edit` and `Write`, which is why
the worker agents say so. Left alone they mostly do not — measured, two `Edit`
calls in fourteen implementer runs, the rest heredocs and scripts through
`Bash`. That count carries a confound: eleven of the fourteen ran while the
skill's old `disallowed-tools` was in force, with no `Write` to call. With it
back — thirteen implementer runs in one plan run, on 2.1.333 — they made 102
`Write` calls, 2 `Edit` calls and 1,180 `Bash` calls. New files arrive as diffs
now; `Edit` is still the exception. A shell rewrite reaches the working tree
just the same, so review is unaffected; what it loses is the diff a person can
read as it happens.

Under `/run-plan` the first of those two has nowhere to land. The session's
transcript gets nothing from a fork until it returns, and the terminal keeps
the fork's newest message and no older one. So the change list goes into the
plan file under the phase, one labelled fact to a line, and the skill carries
a mod, `skills/run-plan/hooks/register.ts`, that Claude Code loads from the
skill's folder. The mod hears the fork's events and tells each handoff in the
session's transcript: who got which phase and how the brief opens, what came
back and after how long, each finding's heading and each ruling of a review,
the orchestrator's own commands, the lines added to the plan file. The one
thing no event holds is what the orchestrator made of a report, so the skill
asks it for that in a line above each call, and the mod puts a reminder to do
so on each delegation's result. It reads what the run did rather than what
the orchestrator was told to say, because the telling was measured failing:
at `medium`, on a plan it found easy, the orchestrator put its progress in its
thinking and delegated with no text at all, and on a real plan of sixteen
phases it wrote the run log above none of 32 delegations. A worker
cannot start unseen and the plan file cannot be edited unseen, so those lines
are there whatever the orchestrator writes. The measurements are in
[Gotchas](gotchas.md#a-forked-run-reaches-the-chat-through-a-mod-not-through-the-fork).

## Delegate, then commit to the delegation

An orchestrator that re-derives what a subagent already reported pays for the
same work twice at the more expensive tier. The rule is: read the diff to
**verify** the work, not to repeat it. Corrections inside a phase resume the same
implementer (it keeps its context); the next phase gets a fresh one; reviewers
are always fresh.

## When not to use this

A fresh subagent starts cold: no conversation, no prior file reads, no warm
cache. So `orchestrator → implementer → orchestrator reads the diff` can pay
twice to read the same problem. For a three-file feature, one continuous Sonnet
session is often both cheaper and better oriented.

Isolation earns its cost when the implementation produces a lot of output, the
run is long, or the phases are genuinely independent.

| Work | Workflow |
|---|---|
| Small, deterministic edit | Sonnet directly; batched Haiku for mechanical sets |
| Normal feature, clear multi-file bug | Sonnet directly, optionally one closing review |
| Long-running or context-heavy feature | `/make-plan` → `/execute-plan` |
| Migration, auth, security, public API, AI integration | Opus plan → `/execute-plan` → review gates |
| Genuinely open-ended architecture | Fable plan → same execution path |
| Plan turns out to be wrong | Stop, fix the plan with the big model, record the deviation, resume |

A typo, an obvious one-file bug, or a fully specified UI tweak does not need a
plan file at all.

## Stopping a stuck implementer

The tempting control is `maxTurns`, and at small values it is the wrong one: a
turn is every agentic step — read the packet, grep, read the service, read the
test, edit, run, read the failure, fix — so a low cap truncates correct work
mid-phase and leaves half-written code behind.

The failure actually worth stopping is *edits that gain no information*. So the
implementer is told: if two materially different repair attempts produce the same
failure and nothing was learned between them, stop and report the failing
command, the hypotheses tested, what changed between attempts, the evidence, and
the most likely next investigation. Three red tests in a row is often just a
correct sequence — the reproduction test failing as designed, then an edge case
surfacing, then a stale fixture.

`maxTurns` as a backstop behind that instruction depends on the version. It
was inert when this was first written — a subagent declaring `maxTurns: 15` ran
65 turns — and it is enforced on 2.1.322, where a `maxTurns: 3` agent stopped
after three and came back marked as stopped at its limit, resumable
([Gotchas](gotchas.md)). The worker agents ship without one: the instruction
above stops the failure that matters, and a number that suits one project's
phases truncates another's. If you add a cap to an agent that edits, set it
well above the longest correct phase you have measured — the implementer runs
behind this page ranged from 31 to 207 assistant records — and check a
transcript to see that it fired where you meant it to.

## Why the read-only agents carry no turn limit

`planning-researcher` and `plan-reviewer` had `maxTurns: 15` and it was removed.
The reasoning above applies to them with more force, not less.

The first reason, at the time, was that it was not doing anything. A researcher
delegated five bugs spanning two repositories was reported back to the planner
as `Done · 21 tool uses · 49.8k tokens · 1m 16s` — and its subagent transcript
shows it was at **turn 33 of an eventual 65** when that happened. A cap of 15
did not stop it at 15, or at all. Inert config is worse than no config: it reads
like a control, so you stop looking for the real one. The cap is enforced now
(measured on 2.1.322), which removes that reason and sharpens the next one: a
cap that does fire stops exactly the kind of agent described below.

What the planner received as the agent's "final answer" was its interleaved
narration — *"Found `AppSetting`, `EnforceAppSettings` middleware… let's dig
in"* — because the run was cut mid-investigation, before the turn that writes
the report. The planner said the answer kept truncating and went back to
grepping the codebase itself at planner rates. Its follow-up then resumed the
agent in the background, where it ran another 32 turns that nothing was waiting
for.

So the shape of the failure is real even though the cap was not its cause: an
agent that searches first and reports last loses everything if it is stopped
early, and the visible symptom is not "stopped early" but "the agent lost its
answer". The defence is to size the delegation so it finishes — see the research
section of `make-plan` — not to add a second stopping condition.

A cap is also the wrong place to economise. Research is already the cheap tier —
`planning-researcher` runs Sonnet at `medium` precisely so breadth-first
grepping does not run at planner rates. That is where the saving comes from. A
turn cap on top of it buys nothing and buys it at the price of the report.

The risk a cap guards against is a runaway *loop*, and what makes a loop
expensive is repeated writes. Neither agent has `Edit` or `Write`. Both keep
`Bash`, because breadth-first `grep` and `git log` are the job — a measured
research run made thirty-odd Bash calls and a handful of Reads. `Bash` is not a
sandbox, and `permissionMode: plan` gates it only in a local install; a plugin
install drops that key (see `gotchas.md`).

So the guarantee here is narrow, and worth stating exactly rather than rounding
up to "read-only": these agents will not sit in a write-test-write loop, so a
search that runs ten turns too long costs ten cheap turns and nothing else. A
truncated report costs the whole delegation.

Cap agents that edit. Let agents that only look, finish. And before trusting any
cap, check a subagent transcript under
`~/.claude/projects/<project>/<session>/subagents/` and count the turns it
actually took.

## Effort

`effort` is available on both skills and agents: `low`, `medium`, `high`,
`xhigh`, `max`, or an integer. The top levels are model-gated.

The split that matters is orchestrator versus implementer. Finding the next
phase, assembling a packet, and checking a box do not need the same reasoning
budget as writing the code. So the orchestrator skill runs `medium` and
`implementer` overrides back up to `high`. Without the explicit `effort: high` on
the implementer it would inherit the orchestrator's `medium`.

The orchestrator's `medium` is conditional, and the condition is invisible while
it holds. Skill frontmatter applies for the current turn only, so `medium`
survives a run only while every delegation stays in the foreground: a
backgrounded worker's completion notification starts a new turn at the
*session's* effort. Measured `medium`→`xhigh` at the first notification in three
runs (2.1.239, 2.1.251, 2.1.259). Two defences, both in the settings snippet —
`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` in the project `env` keeps delegations
in the foreground, and the session should be set to Sonnet at `medium` before
`/execute-plan` is invoked (`modelSettings.claude-sonnet-5-5.effortLevel` makes
that standing — the key is the canonical name of whatever `sonnet` resolves to,
so it needs revisiting when the alias moves). Both are overridden by
`CLAUDE_CODE_EFFORT_LEVEL` if it is set. The foreground half is measured: two
runs on 2.1.322 held `medium` across every main-thread record. See
[Gotchas](gotchas.md).

Agent `effort` is fixed per definition — there is no per-invocation knob. So
"bump the final review to `xhigh`" is not something the orchestrator can do; it
would need a second agent definition. The reviewer stays at `high`, and the final
gate is deepened by telling it in the delegation that this is the whole
accumulated change set against every success criterion.

