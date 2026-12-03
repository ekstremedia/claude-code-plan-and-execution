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

**While you run, the terminal shows your newest message and one line that
summarises your newest thinking. Neither stays: the next message replaces
both.** So what the user is to read, you write as text. Where this skill's run
log is loaded, it tells the user each handoff as it happens, from the calls
themselves: who got which phase, how long it took, the first line of each
report with its findings and rulings, the commands you run yourself, and the
lines you add to the plan file. It copies your messages too. The user cannot
answer a question while you run, and a message they type waits for their own
session until you have ended. Seven parts of the procedure change with that:

- *Every delegation's `description` opens with its position:* `Phase 3/6: …`,
  `Review 3/6: …`, `Final review 6/6: …`. The run log reads the phase and the
  total from it, and the task list shows the description alone. A description
  without it leaves the user's screen on the wrong phase.
- *Step 3, and every other delegation.* The run log knows what happened. It
  does not know what you made of it. Above each `Agent` call and each
  `SendMessage` to a worker, in the same message, write one or two lines: your
  reading of the report you just got, and what happens next and why.

  ```text
  Review 2 has six findings. Sending four back to the implementer; declining
  4 (token length: the plan's decision 3 keeps it) and 6 (out of this phase).
  ```

  The first delegation of a phase says what the phase is and why this worker.
  Write the same kind of line before a wait of your own, such as a CI run you
  poll: what you wait for and for how long at most. Every `Bash` call you make
  carries a `description` in plain words: the user reads it in place of the
  command.
- *When the run ends or stops.* A run this long is one the user walks away
  from. Load `PushNotification` through ToolSearch as you start. Where it
  loads, send one line through it before your final report: what the user
  would act on first, under 200 characters.
- *Showing the user what a phase changed.* Write that block into the plan file
  under the phase as you check it off, with `Edit`: the run log shows the user
  the lines an `Edit` adds to the plan file, and cannot see a change made
  through `Bash`. One fact to a line, each line opening with its label, so that
  no line is cut and each can be found again:

  ```text
  - [x] Status: done 2026-12-03, 17m. A reused refresh token is rejected and its family stays.
    - Changed: 6 files, +212 −14, 2 new. 14 tests pass.
    - Read: plan-reviewer, 6 findings. Fixed 1, 2, 3, 5.
    - Ruled by plan-reviewer: tokens from before the deploy get a family of their own (the goal says no user is logged out by it). Not taken: revoke them at deploy.
    - Declined: 4, token length: the plan's decision 3 keeps it.
    - Deferred: 6, to an issue at close-out.
  ```

  `Read:` says who read the phase and how much of it: `plan-reviewer`, or
  `me, the full diff, 6 files`. Leave out a label that has nothing under it. It
  is the record of the run if the run stops early, and the final report is
  built from these lines.
- *A scope question the plan does not answer.* A higher model rules on it, not
  you. `plan-reviewer` does that in the finding that raised the question. When
  a worker raised it, or the reviewer left it open, delegate the question to
  `plan-reviewer` on its own: the plan file, the phase, what raised it, the
  options, and that nobody can be asked until this run ends. A worker's
  `Out of scope:` line that you disagree with is such a question, and so is one
  you agree with where the plan can be read the other way: reading the plan
  against the worker is a ruling. The test for ruling is in the reviewer's own
  instructions, so your brief carries the question and those facts alone. It
  answers one of two ways. *A ruling:* follow it, and write it under the phase
  in the plan file as `Ruled by plan-reviewer:` with its reason and the option
  not taken. *The user's:* write the question under the phase as
  `Question for the user:`, stop there, and make the question your final
  report.
- *"The user asked."* That means the plan's `Commits:` line and the
  instruction after the plan file in this run's arguments. Where they differ,
  the arguments win. Everything that line names is part of checking a phase
  off: where it says to push and to keep a pull request's body current, the
  phase is not done until both are. The commit holds the plan file's record, so
the record cannot name the commit: the run log shows it when it is made.
- *A pull request the plan has leave draft.* Its title and body describe the
  branch as it now is. A title written when the branch held only the plan is
  yours to bring up to date in the same step.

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

Build it from the plan file, not from memory: after a long run your context
has been summarised, and the lines under each phase have not. It carries, in
this order:

1. the model you ran as, and only the model: your effort level is not visible
   to you
2. the state: completed, or stopped at a named phase and why; how long the run
   took; the pull request's number and title where there is one
3. each question `plan-reviewer` decided in the user's place, with the option
   not taken, so the user can overrule it: every `Ruled by plan-reviewer:`
   line in the plan file, the final review's included, by phase; "none" when
   it decided none. A finding you declined is not a ruling and goes under 5
4. a row per phase: its result, who read it as its `Read:` line says, what it
   changed in one line. The plan file holds the full blocks, so name it
5. the final gate's verification results, and every finding you declined
6. when stopped on a question: the question, then
   `/run-plan <plan-file> <the answer>` as the way back in
7. the retro the procedure describes, where one is due

An issue or pull request number in the report is copied from the output of
the command that made it, with its title beside it.
