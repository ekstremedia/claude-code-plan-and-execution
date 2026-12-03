---
title: Gotchas
description: The things that silently break a model-tiered Claude Code setup — and keep running while they do it.
---

# Gotchas


Things that break this setup silently — where it keeps running and quietly stops
doing what you think it does.

The checkable ones are mechanized:
[`scripts/doctor.sh <project>`](https://github.com/ekstremedia/claude-code-plan-and-execution/blob/main/scripts/doctor.sh)
asserts them against a live install — the model-override variables, the dual
distribution paths, a dropped `permissionMode`, backgrounded delegations,
unadapted worker agents, a worker allowlist that hides MCP servers, a skill
that withholds a tool its workers need, a `/run-plan` that has lost its fork,
its agent or its procedure, wrapper refusal (`--probe`), a stale plugin
snapshot. Prose is for understanding a failure; run the doctor to
find one.

## Do not run `/make-plan` from plan mode

Plan mode injects its own workflow into the session, and that injection outranks
a skill body. Two things follow, both observed in a real run:

- *"In this phase you should only use the Explore subagent type"* — so every
  research delegation goes to `Explore`, which inherits the session model. The
  cheap researcher tier is bypassed and breadth-first grepping runs at planner
  rates.
- *"this is the only file you are allowed to edit"*, pointing at the harness's
  own plan path. The plan lands in `~/.claude/plans/<auto-slug>.md` instead of
  `plans/<PlanName>.md`, outside version control, usually followed by a copy —
  so now there are two.

The symptom is a plan in the wrong directory and no `planning-researcher`
anywhere in the agent list. Hardening the skill's wording does not fix it; the
skill never had the last word. `/make-plan` therefore checks for plan mode and
refuses, and `plansDirectory` is worth setting so that even the plan-mode path
stays inside the repository.

## `message.model` is not the pin record, and what it records changed

The authoritative record of a skill's model pin is the `command_permissions`
attachment emitted when the skill is invoked:

```json
{"type": "command_permissions", "allowedTools": ["Read","Glob","Grep","Bash","Write","Agent"], "model": "claude-opus-5"}
{"type": "command_permissions", "allowedTools": [], "model": "claude-sonnet-5"}
```

A skill with no `model:` pin logs **no `model` key at all** — so the key's
presence is itself the signal that frontmatter was applied.
[`scripts/verify-models.py`](https://github.com/ekstremedia/claude-code-plan-and-execution/blob/main/scripts/verify-models.py)
pulls this out of a transcript for you.

The `model` field on assistant records answers a different question, and the
answer changed between versions. On **2.1.220–2.1.239** it recorded the
*session's* configured model for the whole run: one `/execute-plan` session
logged `claude-opus-5` on all 521 main-thread turns while the skill was
executing on Sonnet. On **2.1.259** it recorded the *effective* model: an Opus
session logged `claude-sonnet-5` for the `/execute-plan` turn, then
`claude-opus-5` from the first subagent notification — which is where the pin
was lost, not where the tiering was designed to hand over. Either way, read as
"which model ran this skill" it gives a wrong answer, for two different reasons.

The field that held up across every version measured here is the top-level
**`effort`** on assistant records: it is present on every one of them, and it
moved at the pin drop in all three runs below.

For **subagent** transcripts, under `<session>/subagents/agent-<id>.jsonl`,
`message.model` is worth reading: a worker's "session" is its own run, so the
model recorded there is what the worker actually ran — the frontmatter pin,
unless the delegation passed an explicit `model` override. Measured on 2.1.238, one
Sonnet-configured `/execute-plan` session: the implementer's transcript records
`claude-sonnet-5`, the quick-implementer's records Haiku, the reviewer's records
`claude-opus-5` — three tiers, all diverging from nothing, each matching its
pin. The adjacent `agent-<id>.meta.json` names the `agentType`, which is what
lets `verify-models.py` attribute token usage per tier.

## A skill's model pin dies at the first subagent notification

A skill's `model:` and `effort:` frontmatter *"applies for the rest of the
current turn"*, and *"the session model resumes when you send your next
prompt"* ([skills docs](https://code.claude.com/docs/en/skills.md)). The second
half is the trap: a subagent completion is a new turn, and nobody sent a prompt.

Every delegation is backgrounded by default now, and its completion arrives as a
user record with `origin.kind: task-notification` and `promptSource: system`.
That record starts a new turn, and the new turn runs on the **session** model at
the **session** effort. Nothing in the transcript announces it.

Measured in three real `/execute-plan` runs in one project, with no user input
between the skill turn and the flip:

| Date | Version | Session | Skill turn | From the first notification |
|---|---|---|---|---|
| 2026-08-22 | 2.1.239 | Fable, `xhigh` | fable, `medium` | fable, `xhigh` (12:09) |
| 2026-08-29 | 2.1.251 | Sonnet, `xhigh` | sonnet, `medium` | sonnet, `xhigh` |
| 2026-09-06 | 2.1.259 | Opus, `xhigh` | `claude-sonnet-5`, `medium` | `claude-opus-5`, `xhigh` (17:28:44) |

The 2.1.259 run then cascaded into the worker tier: the now-Opus orchestrator
passed `model: opus` explicitly on all seven `implementer` delegations — the
`Agent` tool's per-invocation `model` parameter overrides the agent file's
`model:` — and those subagent transcripts record `claude-opus-5` against a
`model: sonnet` agent definition. One dropped pin can take the rest of the
tiering with it.

`/make-plan` has the same shape from the other side: a 2026-08-18 run in a Fable
session, skill pinned `opus`, ran everything after the first
`planning-researcher` notification on Fable at `high` — including writing the
plan.

A typed message ends the turn the same way. Measured twice on 2.1.332, in
sessions set to `high` with every delegation in the foreground: the
orchestrator ran at the skill's `medium` until a message was typed mid-run, and
at `high` from the next record on. Steering a run is fine; it is one more
reason the session's own settings have to be the ones you want.

Three defences, and use all of them:

- **Keep the delegations in the foreground.** Set
  `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` in the project's `.claude/settings.json`
  `env`, so a delegation's report comes back inside the turn that asked for it
  and the turn never ends. See *Subagents run in the background since 2.1.232*
  below for why nothing in an agent file can do this, and for the measurement.
- **Leave `CLAUDE_CODE_EFFORT_LEVEL` unset.** It takes precedence over
  `/effort`, `--effort`, `modelSettings`, `effortLevel` *and* skill or subagent
  frontmatter ([env vars](https://code.claude.com/docs/en/env-vars),
  [model config](https://code.claude.com/docs/en/model-config)). Set to
  `xhigh`, it silently overrides the orchestrator's `medium` and the
  researcher's `medium` whether or not the pin holds.
- **Set the session, not just the skill.** `/model sonnet` and `/effort medium`
  before `/execute-plan`, or `claude --model sonnet --effort medium`. `/clear`
  keeps the session's current model and effort, so clearing is not setting them.
  `modelSettings.<model>.effortLevel` in settings is the standing version of the
  same safety net — see `templates/settings.snippet.json`. The key is the
  model's canonical name, the one `/effort` writes there itself
  (`claude-sonnet-5-5`), not the alias. An entry keyed on the name `sonnet`
  resolved to one release ago pins nothing, and nothing says so: this
  repository's own snippet carried `claude-sonnet-5` after the alias had moved
  on. Re-check the key when a release moves the alias.

The one-line check: no delegation answers *"Async agent launched
successfully"*, `verify-models.py` counts zero task-notifications and reports
`foreground` for every worker, and the `effort` field on assistant records
stays at the skill's value for the whole run. `verify-models.py` prints a
WARNING naming the exact record where it stopped.

`/run-plan` takes the pin out of the session instead of defending it there: the
orchestrator is a subagent, and a subagent's model and effort are its own. See
*A forked skill is a subagent, and its rules are a subagent's*, below.

## `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` overrides every `model:` pin

Claude Code resolves a subagent's model in this order
([sub-agents docs](https://code.claude.com/docs/en/sub-agents.md)): the
delegation's own `model` argument, the agent's `model:` frontmatter,
`CLAUDE_CODE_SUBAGENT_MODEL`, the session model. So that variable is only a
default for agents with no pin, and the four agents here keep theirs.

It was not always so. *"Before v2.1.251, `CLAUDE_CODE_SUBAGENT_MODEL` came
first in this order and overrode both the per-invocation parameter and the
frontmatter."* Earlier versions of this page said exactly that, and it stayed
here after it stopped being true.

What does the damage now is `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` (2.1.257 and
later): with it on, *"Claude Code ignores the `model` field in subagent
definitions, and Claude can't pass a model when it starts a subagent"*. Set it
"for consistency" and you have silently overridden the Haiku
`quick-implementer` and the Opus `plan-reviewer` — the tiering is gone and
nothing tells you. Do not set it. Frontmatter pins are targeted and sufficient.

The doctor fails on `_FORCE`, fails on the plain variable when the installed
Claude Code is older than 2.1.251, and otherwise only warns about it.

Managed settings can do the same thing through `availableModels` and
`modelOverrides`, which remap aliases at the policy level.

## Plugin agents drop `permissionMode`, `hooks`, and `mcpServers`

Claude Code says so directly: *"sets `<field>`, which is ignored for plugin
agents. Use `.claude/agents/` for this level of control."*

`planning-researcher` and `plan-reviewer` use `permissionMode: plan` to be
*unable* to write. Installed via the plugin they are only *instructed* not to.
If that distinction matters, use `install.sh`.

## A `tools:` allowlist hides every MCP server

An agent's `tools:` is exact: it gets what the list names and nothing else. The
worker agents shipped up to 0.2.0 with `Read, Write, Edit, Bash, Glob, Grep`,
which names no `mcp__` tool, so the implementer could reach none of the MCP
servers the session had connected: framework docs, the project's database tools,
the issue tracker. Adding `ToolSearch` does not fix it, because `ToolSearch` only
loads deferred tools that the allowlist already admits. Measured: an implementer
whose list held `ToolSearch` and named tools from three servers loaded exactly
those, and `select:mcp__nuxt-ui__search-components` came back empty while the
main session used that tool without trouble.

Since 0.2.1 the two worker agents declare no `tools:` and inherit the session's
full tool set, MCP servers included. The read-only agents keep their allowlists:
on the plugin path, where `permissionMode` is dropped, the allowlist is the only
thing that stops them from writing.

`--update` leaves adapted worker files alone, so an older install keeps the old
line. Delete it, and the doctor stops warning. If you want an allowlist anyway,
grant servers whole with `mcp__<server>__*` so tools a server adds later come
along. A running session can keep the agent definition it loaded at startup, so
check in a fresh session.

## A skill's `disallowed-tools` reaches every worker

Up to 0.3.1 `/execute-plan` carried `disallowed-tools: Write, NotebookEdit`, to
keep the orchestrator from creating files. The
[skills docs](https://code.claude.com/docs/en/skills.md) describe the field as
*"Tools removed from Claude's available pool while this skill is active"* and
say nothing about subagents. The harness does. A worker that calls the tool
gets:

```text
No such tool available: Write. Write is disabled for this session, in subagents as well as here.
```

So the restriction meant for the orchestrator took `Write` from the
implementers, whose job is creating files.

Measured over the 18 `/execute-plan` invocations still on disk here, 2.1.322 to
2.1.333: 37 workers were spawned while the skill's turn was alive, and not one
completed a `Write` call in that time. Thirteen of them called it and got the
error above, in five runs (2.1.322, 2.1.325, 2.1.331, 2.1.332, 2.1.333). Twelve
carried on, eleven by writing the files from shell heredocs instead. The
thirteenth stopped and reported it, which is how this was found.

It stayed hidden for three weeks, for three reasons that each look like
something else:

- **A worker that is not offered `Write` does not ask for it.** The tool is
  absent from its pool, so nothing is ever denied at a prompt, and the workers
  were writing files from the shell anyway.
- **0.3.0 told the workers to use it.** *"Change files with the `Edit` and
  `Write` tools"* went into both worker agents on 2026-11-11, and the first
  refused call is from that day. The restriction was older than the symptom.
- **The restriction lasts exactly as long as the skill's turn.** *"In the main
  conversation, the restriction clears when you send a message after the turn
  that invokes the skill ends."* Foreground delegation — the fix for the model
  pin, above — keeps that turn alive for the whole run, so the restriction
  covered every worker in it. In the three runs where a message was typed
  mid-run (2.1.332, 2.1.333), the next tool-pool update re-added `Write` and
  `NotebookEdit` and the workers after it used them. An answer to a question
  dialog did not clear it; the typed message a minute later did.

Frontmatter cannot scope this. There is no "main thread only" for a skill's
tool restriction, and a worker's own definition cannot opt back in. So since
0.3.2 the skill withholds nothing, the orchestrator is instructed to leave the
tree to the workers, and both worker agents are told to stop and report a
missing `Edit` or `Write` rather than go around it — see
[Design](design.md#what-the-orchestrator-is-actually-prevented-from-doing).

`install.sh --update` replaces the skill, and the doctor fails on an installed
`execute-plan` that still disallows a tool the workers need. The reach is not
specific to this skill: any skill invoked in a session that then delegates
passes its `disallowed-tools` down the same way.

A forked skill can scope the restriction after all, through the agent it names
rather than through its own frontmatter. That is the next section.

## A forked skill is a subagent, and its rules are a subagent's

`/run-plan` carries `context: fork`, so Claude Code runs its text as the task of
a subagent instead of in the session. Six things follow. Each was measured in
interactive sessions on 2.1.334, and none is what the same frontmatter does in
an ordinary skill.

**The pin holds for the whole run.** With `context: fork` the skill's `model:`
is *"the forked subagent's per-invocation model"*, and `effort:` *"sets the
forked subagent's effort level"*
([skills docs](https://code.claude.com/docs/en/skills.md)). They override the
named agent's own: a fork onto an agent pinned `haiku`/`low`, from a skill
pinned `sonnet`/`medium`, ran on `claude-sonnet-5-5` at `medium`. Nothing
replaces them at a notification or a typed message. A two-phase `/run-plan`
started from an Opus session recorded every orchestrator record on
`claude-sonnet-5-5` at `medium`, the implementers at `high`, the reviewer on
`claude-opus-5-5`, and the session's own transcript holds no assistant record
at all. The fork's report lands in the session as command output, so the
planner's model makes no request until you type again.

**`disallowed-tools` on the skill hits the wrong tier.** On a forked skill,
`disallowed-tools: Write, NotebookEdit` left the fork with `Write` in its tool
list and took `Write` from the worker it delegated to: the reverse of the
intent. The restriction that works is the agent's. `disallowedTools: Write,
NotebookEdit` in the agent the skill names took both from the orchestrator,
`ToolSearch` could not load them back, and the worker it spawned kept `Write`
and created its file with it. That is the scoping a skill's frontmatter cannot
express, and it is what `agents/plan-orchestrator.md` is for. Lint and the
doctor both fail on a `disallowed-tools` line in `run-plan` that names a tool
the workers need.

**The `agent:` line does not resolve to a plugin's agent.** Plugin agents are
namespaced (`plan-and-execute:plan-orchestrator`). A forked skill in a plugin
loaded with `--plugin-dir`, naming a plugin agent by its bare name, ran as
`general-purpose`: no error, no restriction, and none of the agent's own text.
On the plugin path `/run-plan` therefore works, with an orchestrator that is
only instructed to leave the tree alone, as `/execute-plan`'s is. This is why
everything the orchestrator has to know is in the skill's text and the agent
file adds only the fence. `verify-models.py` warns when a `/run-plan` ran as
anything but `plan-orchestrator`.

**It cannot ask, and it cannot be told.** `AskUserQuestion` is not in a
subagent's tool set, and `ToolSearch` does not load it. A message typed while
the fork runs is queued (*"Queued · ctrl+x ctrl+s to send now"*) and delivered
to the session after the fork has returned; the fork never sees it. Permission
prompts do come through, labelled with the agent that asks (in the probe,
*"Bash command · from the leaf agent"*). So `/run-plan` turns "stop and ask" into "write
the question into the plan file and report it", and takes the answer as an
argument to the next run. `Esc` stops the run and puts the command back in the
prompt; a run interrupted after its first phase continued at the second when
the command was sent again, from the record in the plan file.

**Without the foreground switch the run ends at its first delegation.** With
`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` the forked orchestrator's delegations
returned in the foreground (`requestShape: foreground`, `spawnDepth: 1`), and
`SendMessage` resumed a worker and handed its result back to the fork. Without
it the worker was launched in the background, the orchestrator reported that it
was waiting, and that report was the end of its run: the worker's completion
notification went to the session, which picked the work up on its own model.
The [sub-agents docs](https://code.claude.com/docs/en/sub-agents.md) say a
subagent that launches background subagents *"waits for their results before
it finishes"*; that is not what this run did. The doctor's foreground check
covers both routes.

**A phone following the session sees a task count, then the report.** While a
fork runs, the session's transcript gets no user, assistant or system record:
the typed command itself is written when the fork returns, with the report as
command output. Remote Control shows that transcript, so a 95-minute run showed
a phone the session's title and a count of running tasks. Three ways to put
something there were measured from a forked skill. Hooks fire inside the fork
(`PreToolUse`, `PostToolUse`, `SubagentStart`, `SubagentStop`, from settings
and from a local agent's frontmatter), and their `systemMessage` is recorded in
the subagent's transcript, not the session's. `SendUserFile` loads through
`ToolSearch` and answers *"1 file delivered to user"*; no card appeared in the
phone's chat. `PushNotification` loads the same way and answered *"Terminal
notification sent. Mobile push requested."* with the terminal idle for a
hundred seconds (*"Not sent — this terminal is active"* a minute after a
keystroke there). The phone showed none of the three sent from a forked skill,
and did show the one sent from the session itself two minutes before the last
of them, in the same Remote Control session with the same answer from the
tool. So what `/run-plan` can do is on the terminal side: it writes its run log
above each delegation, which is the message the terminal keeps on screen;
opens each delegation's description with the phase position; and sends one
notification when the run ends or stops, for the desktop. Since 2.1.335 a mod
beside the skill also copies the run into the session's transcript as it goes
([the next section](#a-forked-run-reaches-the-chat-through-a-mod-not-through-the-fork));
those lines did not reach a phone either: one connected through Remote Control
to a run of two hours showed an empty page. `/execute-plan` runs in the
session and is the route to read from a phone.

## A forked run reaches the chat through a mod, not through the fork

Measured on 2.1.335, on a three-phase plan run six times in a throwaway
project. The section above ends with what a fork cannot put in front of you.
This is what does.

**Under the command, the terminal keeps the fork's last three items.** A text
message counts as one item and is drawn whole: one of eighteen lines was shown
in full. A tool call is one item too, so text followed by three tool calls has
scrolled away. That is why the skill has the orchestrator write its run log in
the same message as the delegation: text, then the `Agent` call, and nothing
after it until the worker returns.

**The orchestrator does not write that message reliably.** On the three-phase
plan, at `medium`, most delegations went out with no text: five of seven
delegating calls in the first run, with nothing in the way. Its transcript
shows where the words went: a
thinking block reading *"Preflight passed cleanly, so Phase 1 (slugify) is
going to the implementer now"*, then the call. Of thinking the terminal draws
one summarising line under the command, which the next message replaces. A
longer real run the day before, on the previous version's text, had a line
above every delegation, so this is variance and not a rule.

**Refusing the call does not fix it.** A mod can answer a `tool.call` with
`{ deny }`, and the reason reaches the fork as the tool's error. A version of
the run log refused a delegation that had no text above it. In one run two of
four refusals were followed by the run log; in the next, none of six, the
orchestrator sending the bare call again each time. Every refusal costs a
model round and a re-sent phase packet. The run log that shipped refuses
nothing.

**Asking in the skill's text does not fix it either.** 0.6.0 asked for a run
log above every delegation and copied it into the chat. On a real plan of
sixteen phases, 2h14m, the orchestrator sent 32 delegations and wrote that log
above none of them; its text over the whole run was five sentences and the
final report. The chat had the workers' lines and each report's first line,
and none of what a person following the run wants: of seven reviews with 59
findings and 10 rulings it showed seven opening sentences. In the same hour
the session itself, working silently, got a reminder from the harness (*"The
user hasn't heard from you in a while — say in a few words what you're doing,
then continue"*) and wrote a line three seconds later. A forked skill gets no
such reminder: none in the orchestrator's transcript, none in its 25
workers'.

So since 0.7.0 the run log tells the run from the calls themselves, and asks
the orchestrator only for what the calls do not hold: its reading of a report,
in a line. A `tool.call` hook can add `context` to a result, which the model
reads after it and the user never sees; the mod adds that reminder to each
delegation's result. The orchestrator's own `Bash` calls are told by their
`description`: at close-out, with no worker running, they were twenty minutes
of the run (nine issues filed, a pull request marked ready, two waits) under
two lines of chat.

Measured on 2.1.335 on a two-phase plan in a throwaway project, run three
times headless: with the reminder in place the orchestrator wrote its reading
above every delegation of the last two runs (*"Review 2 has two low findings.
Declining 1 (empty input is out of scope in the plan). Sending 2 …"*), and the
chat held each finding's heading, each ruling, both commits and the record
under each phase. What a headless run cannot show stays unmeasured: the band
above the prompt and the line under it as a terminal draws them.

**To test the run log without a terminal**, name the skill's folder as a
plugin: `claude -p "/run-plan plans/X.md" --plugin-dir
.claude/skills/run-plan --output-format stream-json --verbose`. Its lines
arrive as `system` messages of subtype `ui_log`, the status line as
`ui_status`. Without `--plugin-dir` a `-p` run in a new folder did not load
the mod from the skill's folder at all, and said nothing about it.

**A message typed during the run is the session's, not the run's.** Fifty-five
minutes in, a message was typed at the run's prompt, asking for a merge of
`main` and a full test run once every phase was done. It sat in
the queue for 1h19m. The orchestrator never read it, marked the pull request
ready and reported green on a branch without `main`. When the fork returned,
the session answered the message itself, on its own model, with no worker and
no review. The run log now says so when the message is typed.

**A mod in the skill's folder sees the whole run.** Claude Code loads a hooks
module from `.claude/skills/<name>/` when that folder holds a
`.claude-plugin/plugin.json` and a `hooks/hooks.json` naming it: at session
start, with no install step and no question asked (the debug log names it
`run-plan@skills-dir`, tier `user`). The skill beside it stayed a project
skill and still forked onto its `agent:`. It is read at session start only:
the same files dropped into the folder of a session already running, a run
under way in it, were not picked up, so an install made mid-run shows nothing
until Claude Code is restarted there. The same module named from a
`hooks/hooks.json` at the plugin's root loaded on the `--plugin-dir` path
(`plan-and-execute@inline`); a run was not driven through it there. The debug
log also says the modules wait on a rollout flag
(`tengu_plugin_hooks_modules`), so an account without it loads nothing. From
the module:

- `turn.start`, `tool.call` and `agent.report` are raised for the fork and for
  each worker under it, with the loop's `agentId`. A worker resumed with
  `SendMessage` raises `turn.start` again.
- `$.session.messages({ agentId })` reads what that loop has written. Each
  content block is a row of its own: a message's text is one row, each of its
  tool calls another. The Messages API form (`as: "api"`) was split the same
  way, so neither says whether a call had text in its own message.
- `$.ui.log(text)` appends a dim line to the session's transcript while the
  fork is still running. The lines stack above the command. A newline inside
  one call is drawn as a replacement character, so the mod logs a line at a
  time.
- A `tool.call` hook on `Edit` reads `old_string` and `new_string`, which for
  the orchestrator is the block it writes under a phase.

**A message's rows arrive after its tool call is raised.** At a `tool.call`
the transcript did not yet hold the row of that call, nor reliably the text
above it; both were there within a tenth of a second. A hook that reads the
rows at that moment reads the message before. So at a delegation the mod waits
for the call's own row, up to a second, and the text above it is copied before
the worker starts.

**What the mod copies.** A line when a worker starts and one when it reports,
with the first line of the report; the first line of each message a worker
writes; each message the orchestrator writes, less a run-log line already
shown; and the lines an `Edit` adds to the plan file. The first, second and
last do not depend on what the orchestrator chooses to say. The API is early
access (the declaration file says it *"may change between releases without
notice"*), so the skill's text does not depend on the mod: without it the run
is what it was before, the newest message under the command and the report at
the end. The doctor passes on an install that has the mod beside the skill and
warns on one that lacks it.

**`subagentStatusLine` is on its way out.** 2.1.335 says at startup that it is
*"deprecated in favor of mods and will stop working in a future release"*. It
still ran the script and drew the rows there, and a row's content may hold
several lines. The worker rows in this repo still use it.

**Driving these measurements.** `env -i` for the probe session needs `USER`
and `LOGNAME` beside `HOME`, `PATH` and `TERM`: without them the session
started as *"API Usage Billing"* and answered *"Not logged in"*. And the
folder-trust prompt of a project that pre-approves permissions opens on *"No,
exit"*.

## A probe project under Claude Code's temp directory loads no `CLAUDE.md`

Found while measuring the forked skill, on 2.1.334. A throwaway project
created under the session scratchpad (`/private/tmp/claude-<uid>/…`) started
with no `CLAUDE.md` in context: not in the session, not in any subagent, though
the file sat in the project root. The same project copied under the home
directory loaded it everywhere: the session, a forked skill's orchestrator, and
the worker below it. A probe of what a subagent inherits says nothing if it ran
in the first place.

## A skill's `allowed-tools` is a grant, not a fence

`/make-plan` declares `allowed-tools: Read, Glob, Grep, Bash, Write, Agent`,
and earlier versions of these pages read that as the planner's whole toolbox —
no `Skill`, no `Edit`. It is the opposite kind of list. In a skill,
`allowed-tools` names *"Tools Claude can use without asking permission during
the turn that invokes this skill"*, and the
[skills docs](https://code.claude.com/docs/en/skills.md) add: *"It does not
restrict which tools are available: every tool remains callable, and your
permission settings still govern tools that are not listed."*

Measured in the two `/make-plan` turns still on disk here (2.1.325, 2.1.332):
under that line the planner called `ToolSearch`, `AskUserQuestion` and MCP
tools (six calls). None of them is on the list.

Two consequences. What keeps the planner to one file is its instructions, as
with the orchestrator. And the line is a standing pre-approval: for the
planning turn, every `Bash` command and every `Write` is approved in advance,
with no permission prompt. Delete `Bash` and `Write` from the line if you would
rather be asked; `templates/settings.snippet.json` pre-allows the read-only git
commands on its own.

A tool list that does restrict is an **agent's** `tools:`, which is why the two
read-only agents keep theirs.

## Do not run both distribution paths at once

Plugin agents are namespaced — `plan-and-execute:planning-researcher` — so they
do **not** shadow a project's `.claude/agents/planning-researcher.md`. Both load,
under different names, and the orchestrator picks one. Measured here: it picked
the plugin copy, the one that had lost `permissionMode: plan`, while the enforced
project copy sat unused. The read-only guarantee degraded to prompt-only and
nothing said so.

Pick one path per project. If projects are installed with `install.sh`, leave the
plugin disabled in `~/.claude/settings.json`.

## A directory-source plugin is a snapshot, not a live link

`/plugin marketplace add /path/to/repo` copies the tree into
`~/.claude/plugins/cache/` at install time. Editing the repo afterwards changes
nothing that Claude Code loads, and the cache stays pinned to the installed
version string — so bumping only file contents, without bumping `version` in
`plugin.json`, gives you no way to tell a stale install from a fresh one. Develop
against `install.sh`; use the plugin to test the packaged path.

## Built-in Plan and Explore skip `CLAUDE.md`

And built-in Plan inherits the main-session model — so in a planning session it
runs your expensive planner to do grep work. That is why
`planning-researcher` exists: it is pinned to Sonnet regardless of the session
model, and, being a custom agent, it does inherit `CLAUDE.md`.

## Auto-delegation not happening? It is the `description`

Almost always. Start it with "Use this agent to…" and include "use proactively".
The `description` is what the orchestrator matches against; the body is only read
after the agent is chosen.

## Model aliases float

`model: opus` became a different model on a release, with the same config and no
warning. Capability went up; behaviour moved too, and a prompt tuned to the
previous model can get quietly worse — see [Prompting](prompting.md) for the
severity-filter case, which is exactly this.

Pin a full model ID only if you actually want frozen behaviour. You then own the
upgrade manually, and you lose portability: aliases resolve differently across
providers, and on some setups `sonnet` still points at an older generation. You
cannot have both provider portability and a guaranteed model version — pick one
deliberately.

## `plansDirectory` must be inside the project root

*"Custom directory for plan files, relative to project root. If not set, defaults
to `~/.claude/plans/`."* An absolute path outside the repository is rejected.

## Subagent resume is real, and reviewers must not use it

A parent session can continue a completed subagent by messaging its agent id; the
subagent keeps its full prior context. Use it for corrections inside the current
phase — the implementer already knows what it did. Never for a reviewer: the
value of a review is the fresh context, and a resumed reviewer is reviewing its
own framing.

## Subagents run in the background since 2.1.232, and `run_in_background` is gone

Both skills here are built on the opposite assumption: the planner needs the
research before it can write the plan, and the orchestrator needs the code on
disk before step 4 can diff it. Backgrounded, the orchestrator reviews an empty
diff, the planner starts re-deriving evidence that is still in flight, and both
lose their model pin at the notification (*A skill's model pin dies at the first
subagent notification*, above).

`run_in_background: false` used to be the instruction for this, and it is dead
text now. Across 355 `Agent` calls in local transcripts (2.1.233–2.1.272) it was
passed 5 times, and all 5 tool results came back *"Async agent launched
successfully."* — the harness ignored it. The current tool schema, on 2.1.272,
has no such parameter at all.

The [sub-agents docs](https://code.claude.com/docs/en/sub-agents.md) say why.
**Fork mode** is on by default in interactive sessions from 2.1.232, and with it
on, Claude Code *"runs the subagent in the background, forks and non-fork
subagents alike, and Claude can't ask for the foreground"* — the
`run_in_background` parameter is removed from the tool. Every measured pin drop
above is on a version past that line. The agent frontmatter field `background`
only has a documented `true` meaning (keep this agent in the background even
when Claude asks for the foreground); `background: false` is not a foreground
request, and an earlier draft of this fix that relied on it was wrong.

Two documented ways out, and only the first is deterministic:

- `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` — *"runs the subagent in the
  foreground, in every kind of session and whether or not fork mode is on"*. Set
  it in the project's `.claude/settings.json` `env`
  (`templates/settings.snippet.json`); `scripts/doctor.sh` asserts it. The cost
  is that it also disables `run_in_background` on Bash and the Ctrl+B shortcut
  in that project.
- `CLAUDE_CODE_FORK_SUBAGENT=0` turns fork mode off, after which Claude runs a
  subagent *"in the foreground when it needs the result before continuing"* —
  Claude's judgment, not a guarantee.

**Measured, on 2.1.322.** Two interactive `/execute-plan` runs in one project
with the switch in its settings `env`, 2026-11-10:

| Run | Delegations | Task-notifications | Main-thread records | Effort / model on all of them |
|---|---|---|---|---|
| 12:55 | 8 | 0 | 103 | `medium` / `claude-sonnet-5-5` |
| 19:42 | 12 | 0 | 92 | `medium` / `claude-sonnet-5-5` |

Every worker's `.meta.json` in both records `requestShape: foreground`, against
`background` on all sixteen workers of an earlier run in a project without the
switch — and that run logged twelve task-notifications. `verify-models.py`
prints the tally and warns on a backgrounded worker.

One detail moved underneath it. The tool result of a foreground delegation is
no longer the report itself: on 2.1.322 it reads *"This agent's report was
delivered to you as a message from … (its SubagentHandback call)"*, and the
report arrives as a hand-back message inside the same turn. That is still
foreground — no new turn, no pin drop. The thing to watch for is unchanged:
*"Async agent launched successfully"*.

A headless `claude -p` run is not evidence either way: fork mode is off there
by default, so delegations return in the foreground with or without any
setting — which is exactly how the `background: false` draft looked verified
when it was not.

The symptoms of losing this do not look like a scheduling bug. They look like
the agent losing its answer, and like a run that silently changed model.

## `maxTurns` was not enforced, and now is — verify before trusting it

`planning-researcher` carried `maxTurns: 15`. A run of it was measured at **65
assistant turns**: the key was accepted in frontmatter and did nothing, which
is worse than omitting it. It reads like a control, so you stop looking for the
one that actually stopped your agent.

That has changed. Measured on 2.1.322, in a headless `claude -p` run: an agent
declaring `maxTurns: 3`, told to read twelve files one per turn, stopped after
exactly three assistant messages and three tool calls. What came back to the
parent was not narration but a marker — *"this agent stopped at its 3-turn
limit before finishing. It was still calling tools and had produced no
report"* — with the agent id to resume it by. The
[sub-agents docs](https://code.claude.com/docs/en/sub-agents.md) date the
partial marking to 2.1.246.

So the rule is the same and the direction flipped: count for yourself rather
than believing the frontmatter, on the version you run. Subagent transcripts
are written to
`~/.claude/projects/<project>/<session>/subagents/agent-<id>.jsonl`, one JSON
record per line, and the distinct `message.id` values on `type == "assistant"`
records are the turns — a streamed message is written as several records.

It is still gone from both read-only agents, for the reason that never
depended on whether it worked: a cap that fires cuts off the turn that writes
the report. See "Why the read-only agents carry no turn limit" in `design.md`.

## A cut-off agent returns its narration as its answer

When a research or review agent is stopped mid-run — for whatever reason — what
comes back is not an error. It is whatever text the agent had emitted so far,
which for these agents is the running commentary between tool calls: *"Found the
middleware, let's dig in."* It reads like a report that trails off.

Measured: a delegation reported back as `Done · 21 tool uses · 49.8k tokens ·
1m 16s` had, at that moment, written no report at all — and the parent's
follow-up resumed it in the background for another 32 turns whose output nothing
was waiting for.

So "the agent lost its answer" is usually "the agent never got to write one".
Size delegations so they finish, and treat a report that ends on a *"now let's
check…"* as a truncation, not a finding.

## `effort` is fixed per agent definition

There is no per-invocation effort knob. "Bump the final review to `xhigh`" is not
something the orchestrator can do — it would need a second agent definition. If
you want a deeper final gate, either add one, or deepen it in the delegation
prompt by naming the scope: the whole accumulated change set, every success
criterion.

## `opusplan` is the built-in near-equivalent

The built-in `opusplan` mode has the big model plan and a cheaper one execute,
which approximates sessions 1 and 2 for medium-complexity work in one command.
The manual split still wins when you want the plan **on disk**: `opusplan` keeps
it in context, so it dies with the session.

## Fast mode buys latency, not intelligence

`/fast` on Opus is real Opus with faster output, not a downgrade to a smaller
model — but it is priced as a premium. Worth it for an orchestrator you are
watching; wasteful for a background review gate.

## Duplication budget

`CLAUDE.md` holds universal invariants. Agent files hold the role contract plus
at most the one or two rules that bite that role hardest. The skill holds the
orchestration procedure.

Repeating a long pinned test command in both worker agents is a symptom, not a
solution — put it behind a `bin/test-<lang>` wrapper and the duplication shrinks
to one line everywhere. See
[`templates/bin/test-example.sh`](https://github.com/ekstremedia/claude-code-plan-and-execution/blob/main/templates/bin/test-example.sh).

