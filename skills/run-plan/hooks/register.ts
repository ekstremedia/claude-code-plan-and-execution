// The run log: what a /run-plan orchestrator and its workers do, copied into
// the chat while the run is going.
//
// A forked skill is a subagent, and the session's transcript gets nothing from
// it until it returns: the terminal shows the fork's newest message and no
// older one. This module hears the fork's events and appends a line to the
// transcript for each thing a person following the run would want to know,
// with `$.ui.log`: dim, in order, not sent to any model.
//
// It reads what was done, not what was promised. Three of its four sources
// are events the run cannot skip:
//
// - a worker starts, and a worker reports: one line each, the report's first
//   line under the second
// - the orchestrator edits the plan file: the lines it added, which is where
//   the procedure has it record what a phase changed, a ruling made in the
//   user's place, and a question for the user
// - a worker writes a message: its first line
// - the orchestrator writes a message: all of it, less any line already shown,
//   since it repeats its run log in every message that delegates
//
// The last is the one that depends on the model, and it was measured failing:
// at `medium` the orchestrator of a three-phase plan put its progress in its
// thinking and sent most delegations with no text at all.
//
// It only observes. Every hook passes its event on unchanged, and a failure in
// here is swallowed so that it can never hold up a tool call.
//
// Measured on Claude Code 2.1.335, where the mod API is early access: loaded
// from `.claude/skills/run-plan/` beside SKILL.md with no install step, the
// skill still forked as `plan-orchestrator`, and the lines appeared above the
// command while the fork ran.

import type { EngineInterface, Register } from 'claude-code'

// How a run is recognised: the opening of the /run-plan skill's text, which is
// the fork's first message. scripts/lint.py holds the two in step.
const MARKER = 'You are the ORCHESTRATOR of a saved implementation plan'

// The agent the skill names. A run is also recognised by it, which is what
// picks a run up again after this module reloads in the middle of one.
const ORCHESTRATOR = 'plan-orchestrator'

// The calls that hand work to a worker.
const DELEGATING = new Set(['Agent', 'SendMessage'])

// A message's rows reach the transcript a moment after its tool call is
// raised. At a delegation the module waits for the call's own row, so the text
// above it is copied before the worker starts: this many tries, this far apart.
const WAIT_TRIES = 10
const WAIT_MS = 100

const LINE = 200
// A line of the plan file is the record itself: shown nearly whole.
const PLAN_LINE = 600
const PLAN_LINES = 30

type Followed = {
  role: 'orchestrator' | 'worker'
  type: string
  description: string
  // The run this agent belongs to: the orchestrator's id.
  run: string
  startedAt: number
  // The last transcript row already copied.
  cursor?: string
  // A worker's turns so far: the second is a round of fixes.
  rounds: number
  // The first line of its last report, which its transcript holds too.
  reported?: string
  // Reads of its transcript, one at a time.
  queue: Promise<void>
}

type State = {
  followed: Map<string, Followed>
  // Agents looked up and found to belong to no run.
  ignored: Set<string>
  runStart: Map<string, number>
  // The orchestrator's lines already copied, per run.
  shown: Map<string, Set<string>>
}

const elapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)

  if (minutes === 0) {
    return `${seconds}s`
  }

  return minutes < 60
    ? `${minutes}m`
    : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`
}

const lines = (text: string): string[] =>
  text
    .split('\n')
    .map(line => line.replace(/^> ?/, '').trimEnd())
    .filter(line => line.trim() !== '' && !line.trim().startsWith('```'))

const clip = (text: string, width: number): string =>
  text.length > width ? `${text.slice(0, width - 1)}…` : text

const entryFor = (role: Followed['role'], type: string, description: string, run: string, now: number): Followed => ({
  role,
  type,
  description,
  run,
  startedAt: now,
  rounds: 0,
  queue: Promise.resolve(),
})

async function since($: EngineInterface, state: State, run: string): Promise<string> {
  return elapsed((await $.clock.now()) - (state.runStart.get(run) ?? 0))
}

async function adopt($: EngineInterface, state: State, agentId: string): Promise<Followed | undefined> {
  const known = state.followed.get(agentId)

  if (known !== undefined || state.ignored.has(agentId)) {
    return known
  }

  const info = (await $.agent.list()).find(agent => agent.id === agentId)

  if (info === undefined) {
    // Not listed yet: look again at its next event.
    return undefined
  }

  const now = await $.clock.now()
  const parent = info.parentId === undefined ? undefined : state.followed.get(info.parentId)
  let entry: Followed | undefined

  if (parent?.role === 'orchestrator') {
    entry = entryFor('worker', info.type, info.description, parent.run, now)
  } else if (info.type === ORCHESTRATOR) {
    // A run already under way when this module loaded: follow it from here.
    const rows = await $.session.messages({ agentId, last: 1 })

    entry = entryFor('orchestrator', info.type, info.description, agentId, now)
    entry.cursor = Array.isArray(rows) ? rows.at(-1)?.uuid : undefined
    state.runStart.set(agentId, now)
  }

  if (entry === undefined) {
    state.ignored.add(agentId)
  } else {
    state.followed.set(agentId, entry)
  }

  return entry
}

// Copies the rows `agentId` has written since the last read. With `toolUseId`
// it first waits for that call's row.
async function copy(
  $: EngineInterface,
  state: State,
  agentId: string,
  entry: Followed,
  toolUseId?: string,
): Promise<void> {
  const read = () =>
    $.session.messages(entry.cursor === undefined ? { agentId, last: 50 } : { agentId, after: entry.cursor })
  let rows = await read()

  for (let tries = 0; toolUseId !== undefined && tries < WAIT_TRIES; tries += 1) {
    if (Array.isArray(rows) && rows.some(row => row.toolUses.some(use => use.tool_use_id === toolUseId))) {
      break
    }

    await $.clock.sleep(WAIT_MS)
    rows = await read()
  }

  if (!Array.isArray(rows) || rows.length === 0) {
    return
  }

  entry.cursor = rows.at(-1)?.uuid ?? entry.cursor

  const at = await since($, state, entry.run)

  for (const row of rows) {
    const text = row.role === 'assistant' ? lines(row.text) : []

    if (text.length === 0) {
      continue
    }

    if (entry.role === 'orchestrator') {
      const shown = state.shown.get(entry.run) ?? new Set<string>()
      const fresh = text.filter(line => !shown.has(line.trim()))

      state.shown.set(entry.run, shown)
      fresh.forEach((line, index) => {
        shown.add(line.trim())
        $.ui.log(index === 0 ? `${at} · ${line}` : `    ${line}`)
      })
    } else if (text[0] === entry.reported) {
      // Its report, already shown when it came back.
      entry.reported = undefined
    } else {
      $.ui.log(`${at} ·   ${entry.type}: ${clip(text[0] ?? '', LINE)}`)
    }
  }
}

// Copies what `agentId` has written since the last call, when it belongs to a
// run, and answers its entry. Never rejects: a tool call waits on this.
async function follow(
  $: EngineInterface,
  state: State,
  agentId: string,
  toolUseId?: string,
): Promise<Followed | undefined> {
  if (state.ignored.has(agentId)) {
    return undefined
  }

  try {
    const entry = await adopt($, state, agentId)

    if (entry !== undefined) {
      entry.queue = entry.queue.then(() => copy($, state, agentId, entry, toolUseId)).catch(() => {})
      await entry.queue
    }

    return entry
  } catch {
    // The run goes on without its log line.
    return undefined
  }
}

// The lines an edit added to the plan file, under one line naming the file.
async function showEdit(
  $: EngineInterface,
  state: State,
  entry: Followed,
  path: string,
  before: string,
  after: string,
): Promise<void> {
  const had = new Set(lines(before).map(line => line.trim()))
  const added = lines(after).filter(line => !had.has(line.trim()))

  if (added.length === 0) {
    return
  }

  $.ui.log(`${await since($, state, entry.run)} · wrote to ${path.split('/').slice(-2).join('/')}:`)
  added.slice(0, PLAN_LINES).forEach(line => $.ui.log(`    ${clip(line, PLAN_LINE)}`))

  if (added.length > PLAN_LINES) {
    $.ui.log(`    … ${added.length - PLAN_LINES} more lines in the file`)
  }
}

export const register: Register = on => {
  const state: State = { followed: new Map(), ignored: new Set(), runStart: new Map(), shown: new Map() }

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      return next(e)
    }

    if (e.text.includes(MARKER) && !state.followed.has(e.agentId)) {
      const now = await $.clock.now()
      const plan = /^Run: *(\S+)/m.exec(e.text)?.[1]

      state.followed.set(e.agentId, entryFor('orchestrator', ORCHESTRATOR, plan ?? '', e.agentId, now))
      state.runStart.set(e.agentId, now)
      state.ignored.clear()
      $.ui.log(`following ${plan ?? 'the run'}: what the orchestrator and its workers do appears here`)

      return next(e)
    }

    const entry = await follow($, state, e.agentId)

    if (entry?.role === 'worker') {
      entry.startedAt = await $.clock.now()
      entry.rounds += 1
      $.ui.log(
        `${await since($, state, entry.run)} · → ${entry.type}${entry.rounds > 1 ? `, round ${entry.rounds}` : ''} · ${entry.description}`,
      )
    }

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined) {
      const isDelegation =
        DELEGATING.has(String(e.tool)) && state.followed.get(e.agentId)?.role === 'orchestrator'

      await follow($, state, e.agentId, isDelegation ? e.tool_use_id : undefined)
    }

    return next(e)
  })

  // The orchestrator's one use of Edit is the plan file: the phase it checks
  // off, what the phase changed, a ruling, a question for the user.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)
    const entry = e.agentId === undefined ? undefined : state.followed.get(e.agentId)

    if (entry?.role === 'orchestrator' && ran.deny === undefined && ran.isError !== true) {
      await showEdit($, state, entry, e.file_path, e.old_string, e.new_string).catch(() => {})
    }

    return ran
  })

  on('agent.report', async ($, e, next) => {
    const entry = state.followed.get(e.agentId)

    if (entry?.role === 'worker') {
      const report = lines(e.text)[0]

      // Its last message is the report: shown once, under the line below.
      entry.reported = report
      await follow($, state, e.agentId)

      const now = await $.clock.now()
      const outcome = e.status === 'completed' ? 'back' : e.status

      $.ui.log(
        `${elapsed(now - (state.runStart.get(entry.run) ?? now))} · ← ${entry.type} ${outcome} after ${elapsed(now - entry.startedAt)} · ${entry.description}`,
      )

      if (report !== undefined) {
        $.ui.log(`    ${clip(report, PLAN_LINE)}`)
      }
    } else if (entry?.role === 'orchestrator') {
      for (const [id, other] of state.followed) {
        if (other.run === entry.run) {
          state.followed.delete(id)
        }
      }

      state.runStart.delete(entry.run)
      state.shown.delete(entry.run)
    }

    return next(e)
  })
}
