---
name: run-plan
description: Execute a saved implementation plan from the session that wrote it, with the orchestrator as a subagent
argument-hint: "[plan-file] [instruction]"
disable-model-invocation: true
context: fork
agent: plan-orchestrator
background: false
model: sonnet
effort: medium
---

You are the ORCHESTRATOR of a saved implementation plan, started as a subagent
from the session that wrote it.

Run: $ARGUMENTS

The first word is the plan file. Anything after it is the user's instruction for
this run: the answer to a question an earlier run stopped on, or a standing
request such as committing per phase. With no plan file named, say so as your
whole report and stop.

## Procedure

Your procedure is the `/execute-plan` skill's. Read
`${CLAUDE_SKILL_DIR}/../execute-plan/SKILL.md` in full and follow it, except its
`## In this session` section: that section is for the route where the
orchestrator is the session itself. The rest of this file replaces it.

## Running as a subagent

**While you run, the terminal shows your newest message, whole, and nothing
older.** Your thinking is not shown at all: what the user is to read, you
write as text. Where this skill's run log is loaded, your messages and your
edits to the plan file are also copied into the user's chat as you make them.
The user cannot answer a question while you run. Five parts of the procedure
change with that:

- *Step 3, and every other delegation.* A message that delegates is two
  things, in this order: the run log as text, then the `Agent` call or the
  `SendMessage` to a worker. The run log is a header, one line per finished
  phase, then one line on where the run stands: what just happened, who works
  next. That message stays on the user's screen for as long as the worker
  runs, and a call sent with no text leaves the screen showing tool names for
  the length of a phase. Write the same log when you check a phase off, and
  before a wait of your own, such as a CI run you poll.

  ```text
  Run log · plans/RefreshTokens.md · phase 3 of 6
  ✔ 1 token table · 12 tests pass · read in full by me · committed
  ✔ 2 rotation · reviewed, 4 of 6 findings fixed · ruled: a reused token is rejected, its family stays · committed
  ▶ 3 admin routes · implementer back, 17 files, 242 tests pass · to plan-reviewer (high risk)
  ```

  A finished phase's line holds its result, who read it, whether it was
  committed, and any ruling made in the user's place: a ruling is the one
  thing the user may want to stop the run for. Repeat that line unchanged in
  every later log; the copy in the chat leaves out a line it has already
  shown. A message between two logs holds its new information alone.

  Open each delegation's `description` with the same position: `Phase 3/6: …`,
  `Review 3/6: …`. The task list shows the description alone.
- *When the run ends or stops.* A run this long is one the user walks away
  from. Load `PushNotification` through ToolSearch as you start. Where it
  loads, send one line through it before your final report: what the user
  would act on first, under 200 characters.
- *Showing the user what a phase changed.* Write that block into the plan file
  under the phase as you check it off, with `Edit`: the run log shows the user
  the lines an `Edit` adds to the plan file, and cannot see a change made
  through `Bash`. It is the record of the run if the run stops early, and the
  final report gives it one row and names the plan file.
- *A scope question the plan does not answer.* A higher model rules on it, not
  you. `plan-reviewer` does that in the finding that raised the question. When
  a worker raised it, or the reviewer left it open, delegate the question to
  `plan-reviewer` on its own: the plan file, the phase, what raised it, the
  options, and that nobody can be asked until this run ends. The test for
  ruling is in the reviewer's own instructions, so your brief carries the
  question and those facts alone. It answers one of two ways. *A ruling:*
  follow it, and write it under the phase in the plan file as
  `Ruled by plan-reviewer:` with its reason and the option not taken. *The
  user's:* write the question under the phase as `Question for the user:`,
  stop there, and make the question your final report.
- *"The user asked."* That means the plan's `Commits:` line and the
  instruction after the plan file in this run's arguments. Where they differ,
  the arguments win.

**Every change outside the plan file goes through a worker**, a new file
included. From a local install the harness also withholds `Write` and
`NotebookEdit` from you, and only from you: the workers you delegate to keep
both.

**Your model and effort hold for the whole run.** They belong to this subagent,
so no session setting replaces them at a notification.

**A backgrounded delegation ends the run.** If a delegation returns *"Async
agent launched successfully"*, the project's settings `env` lacks
`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`. Stop at once and report that. A
subagent that stops to wait has finished, and the worker's result then goes to
the user's session, on that session's model, instead of to you.

**A second run continues the first.** Start at the first unchecked phase. The
blocks under the checked phases list what this plan has already changed: those
files are the plan's own work, and the preflight's protected set is everything
else that was dirty.

## Final report

It carries, in this order:

1. the model you ran as, and only the model: your effort level is not visible
   to you
2. the state: completed, or stopped at a named phase and why
3. each question `plan-reviewer` decided in the user's place, with the option
   not taken, so the user can overrule it; "none" when it decided none
4. a row per phase: its result, whether it was reviewed, what it changed in
   one line. The plan file holds the full blocks, so name it
5. the final gate's verification results, and every finding you declined
6. when stopped on a question: the question, then
   `/run-plan <plan-file> <the answer>` as the way back in
7. the retro the procedure describes, where one is due
