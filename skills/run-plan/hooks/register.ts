// The run log: what a /run-plan orchestrator and its workers do, told to the
// user while the run is going.
//
// A forked skill is a subagent, and the session's transcript gets nothing from
// it until it returns: the terminal shows the fork's newest message and no
// older one. This module hears the fork's events and tells the run as a
// digest, one group of lines at each handoff:
//
// - work goes to a worker: who, on which model when the call names one, for
//   which phase, and the opening of the brief, which is the orchestrator's
//   decision in its own words
// - a worker comes back: after how long, the first line of its report, and
//   every line of it that is a finding's heading, a ruling, or something left
//   out of scope
// - the orchestrator does something itself: a commit, a push, an issue filed,
//   a wait it sits in, each by the description its `Bash` call carries
// - the orchestrator edits the plan file: the phase it checked off and the
//   record it wrote under it
// - the orchestrator writes a message: all of it, less any line already shown
//
// The first four are events the run cannot skip. The last depends on the
// model, and was measured failing: 32 delegations in one run, none with a line
// of text above it. So a delegation's result carries one reminder back to the
// orchestrator, the same one the harness gives a session that has been quiet,
// and which a fork never gets.
//
// Three places show it. The chat gets the lines, with `$.ui.log`: dim, in
// order, not sent to any model. The status line under the prompt holds where
// the run stands now and the working agent's newest message. The band above
// the prompt holds the last phases finished and the handoffs of the one that
// is open.
//
// It only observes. Every hook passes its event on, and a failure in here is
// swallowed so that it can never hold up a tool call.
//
// Measured on Claude Code 2.1.335, where the mod API is early access: loaded
// from `.claude/skills/run-plan/` beside SKILL.md with no install step, the
// skill still forked as `plan-orchestrator`, and the lines appeared above the
// command while the fork ran.

import type { EngineInterface, Register, RenderElement, Timer } from 'claude-code'

// How a run is recognised: the opening of the /run-plan skill's text, which is
// the fork's first message. scripts/lint.py holds the two in step.
const MARKER = 'You are the ORCHESTRATOR of a saved implementation plan'

// The agent the skill names. A run is also recognised by it, which is what
// picks a run up again after this module reloads in the middle of one.
const ORCHESTRATOR = 'plan-orchestrator'

const REVIEWER = 'plan-reviewer'

// The calls that hand work to a worker.
const DELEGATING = new Set(['Agent', 'SendMessage'])

// A message's rows reach the transcript a moment after its tool call is
// raised. At each of the orchestrator's calls the module waits for the call's
// own row, so the text above it is told before the call is: this many tries,
// this far apart.
const WAIT_TRIES = 10
const WAIT_MS = 100

const LINE = 200
// A line of the plan file is the record itself: shown whole, up to what the
// terminal draws of one row.
const PLAN_LINE = 1000
const PLAN_LINES = 30
// A report's first line, and each line of it worth the user's eye.
const REPORT_LINE = 600
const FLAGGED_LINE = 400
const REPORT_LINES = 24
const BRIEF = 260

// How often the status line's clock moves while nothing else happens.
const TICK_MS = 20000

// What the orchestrator reads after a worker's report. SKILL.md asks for the
// same line; this is what makes it arrive.
const NUDGE =
  'run-plan: the user follows this run in their chat and sees what you write as text, never your thinking. ' +
  'Before your next tool call, in the same message as that call, write one or two lines: what you make of this ' +
  'report, and what happens next (accepted, sent back with which findings, declined and why, to whom).'

// A `description` such as `Phase 3/6: admin routes`.
const POSITION = /^\s*(phase|review|final review|final)\s+(\d+)\s*\/\s*(\d+)\s*:?\s*(.*)$/i

// A line of a report the user should see without opening the report.
const FLAGGED =
  /^\s*(?:[-*]\s*)?\**\s*(ruling|ruled|the user's|question for the user|out of scope|deviation|declined|refused|blocked|not done|not run)\b/i
const RULING = /^\s*(?:[-*]\s*)?\**\s*(ruling|ruled)\b/i
// A finding's heading: `1. **Title** (low, high confidence)`, `**3.** …`.
const FINDING = /^\s*(?:#{1,4}\s*)?\**\s*(?:finding\s+)?\d{1,2}[.)]\**\s+\S/i

// An orchestrator command the user is told of at once: it reaches outside the
// working tree, or records the phase.
const OUTWARD = /\bgit\b[^|;&\n]*\b(commit|push|merge|tag)\b|\bgh\s+(pr|issue|release|run|workflow)\b/
// One it sits in.
const WAITING = /\bsleep\s+\d|--watch\b|\bgh\s+run\s+watch\b|\bgh\s+pr\s+checks\b|\bgh\s+event\s+listen\b/
// A commit's short hash, from `[main 932f063c] …` or, after a quiet commit,
// from the `git log --oneline` line that follows it.
const COMMITTED = /\[[^\]\s]+(?: \([^)]*\))? ([0-9a-f]{7,12})\]|^([0-9a-f]{7,12}) /m

type Phase = {
  n: number
  title: string
  startedAt: number
  doneAt?: number
  reviews: number
  findings: number
  rulings: number
  commit?: string
  // Its handoffs, for the band: newest last.
  notes: string[]
}

type Run = {
  id: string
  plan: string
  startedAt: number
  // The last moment an event was heard: what the band's clocks are drawn from.
  seenAt: number
  total: number
  current: number
  phases: Map<number, Phase>
  commits: number
  // The orchestrator's lines already copied.
  shown: Set<string>
  // What the orchestrator did itself since the last line about it.
  steps: string[]
  // The delegation just raised, for the line its worker's start writes.
  brief?: { model: string; opening: string }
  worker?: { label: string; startedAt: number; last: string }
  // What it is doing itself, when no worker is.
  doing?: string
  ticker?: Timer
}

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
  runs: Map<string, Run>
}

// The run's clock: whole minutes are enough for "how far in".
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

// How long one thing took: to the second under an hour.
const span = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)

  if (minutes === 0) {
    return `${seconds}s`
  }

  return minutes < 60
    ? `${minutes}m${String(seconds % 60).padStart(2, '0')}s`
    : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`
}

const lines = (text: string): string[] =>
  text
    .split('\n')
    .map(line => line.replace(/^> ?/, '').trimEnd())
    .filter(line => line.trim() !== '' && !line.trim().startsWith('```'))

const clip = (text: string, width: number): string =>
  text.length > width ? `${text.slice(0, width - 1)}…` : text

const plain = (text: string): string => text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()

// A tool call's argument, read by name: the tools a build registers differ, so
// the event's own typing is not relied on.
const field = (e: unknown, key: string): string => {
  const value = (e as Record<string, unknown>)[key]

  return typeof value === 'string' ? value : ''
}

const planName = (plan: string): string => (plan.split('/').at(-1) ?? plan).replace(/\.md$/, '') || 'the plan'

const where = (run: Run): string => (run.current > 0 ? `phase ${run.current} of ${run.total} · ` : '')

const finished = (run: Run): Phase[] => [...run.phases.values()].filter(phase => phase.doneAt !== undefined)

const note = (run: Run, text: string): void => {
  const phase = run.phases.get(run.current)

  if (phase !== undefined) {
    phase.notes.push(clip(text, LINE))
    phase.notes.splice(0, Math.max(0, phase.notes.length - 6))
  }
}

// The reviewed half of a finished phase's line.
const reviewed = (phase: Phase): string => {
  if (phase.reviews === 0) {
    return 'not sent to plan-reviewer'
  }

  const rulings = phase.rulings === 0 ? '' : `, ${phase.rulings} ruled`

  return `reviewed: ${phase.findings} findings${rulings}`
}

const doneLine = (run: Run, phase: Phase): string => {
  const took = span((phase.doneAt ?? run.seenAt) - phase.startedAt)
  const commit = phase.commit === undefined ? '' : ` · ${phase.commit}`

  return `✔ ${phase.n} ${phase.title} · ${took} · ${reviewed(phase)}${commit}`
}

// The first line of the status line and of the band.
const header = (run: Run): string => {
  const done = finished(run).length
  const total = run.total > 0 ? ` of ${run.total}` : ''
  const at = run.current > 0 ? `phase ${run.current}${total} · ` : ''

  return `${planName(run.plan)} · ${at}${elapsed(run.seenAt - run.startedAt)} · ${done} done, ${run.commits} committed`
}

const nowLine = (run: Run): string => {
  if (run.worker !== undefined) {
    const said = run.worker.last === '' ? '' : `: ${run.worker.last}`

    return `${run.worker.label} ${span(run.seenAt - run.worker.startedAt)}${said}`
  }

  return run.doing === undefined ? 'orchestrator' : `orchestrator: ${run.doing}`
}

// The band's rows: the header, the last phases finished, the open one with
// its handoffs.
const band = (run: Run): string[] => {
  const rows = [header(run), ...finished(run).slice(-3).map(phase => doneLine(run, phase))]
  const open = run.phases.get(run.current)

  if (open !== undefined && open.doneAt === undefined) {
    rows.push(`▶ ${open.n} ${open.title} · ${span(run.seenAt - open.startedAt)} so far`)
    open.notes.slice(-3).forEach(text => rows.push(`    ${text}`))
  }

  rows.push(`    ${nowLine(run)}`)

  return rows
}

// What of a report the chat gets: its first line, then each flagged line and,
// from the reviewer, each finding's heading.
const digest = (type: string, report: string[], phase: Phase | undefined): string[] => {
  const [first, ...rest] = report
  const out = first === undefined ? [] : [clip(plain(first), REPORT_LINE)]
  let findings = 0
  let rulings = 0

  for (const line of rest) {
    const isFinding = type === REVIEWER && FINDING.test(line)

    findings += isFinding ? 1 : 0
    rulings += RULING.test(line) ? 1 : 0

    if (isFinding || FLAGGED.test(line)) {
      out.push(clip(plain(line), isFinding ? LINE : FLAGGED_LINE))
    }
  }

  if (phase !== undefined && type === REVIEWER) {
    phase.reviews += 1
    phase.findings += findings
    phase.rulings += rulings
  }

  return out.length > REPORT_LINES
    ? [...out.slice(0, REPORT_LINES), `… ${out.length - REPORT_LINES} more flagged lines in the report`]
    : out
}

const entryFor = (role: Followed['role'], type: string, description: string, run: string, now: number): Followed => ({
  role,
  type,
  description,
  run,
  startedAt: now,
  rounds: 0,
  queue: Promise.resolve(),
})

// Moves the clocks and redraws the status line and the band.
async function refresh($: EngineInterface, run: Run): Promise<void> {
  run.seenAt = await $.clock.now()
  $.ui.status(clip(`${header(run)} · ${nowLine(run)}`, 400))
  $.ui.invalidate('ui.render')
}

// The clock a line opens with: to the second while the run is young.
const clock = (ms: number): string => (ms < 600000 ? span(ms) : elapsed(ms))

// One line into the chat, under the run's clock and its phase.
async function say($: EngineInterface, run: Run, text: string, more: string[] = []): Promise<void> {
  run.seenAt = await $.clock.now()
  $.ui.log(`${clock(run.seenAt - run.startedAt)} · ${where(run)}${text}`)
  more.forEach(line => $.ui.log(`    ${line}`))
}

// What the orchestrator did itself and has not been told yet, as one line.
async function flush($: EngineInterface, run: Run): Promise<void> {
  if (run.steps.length > 0) {
    const steps = run.steps.splice(0)

    await say($, run, `orchestrator: ${clip(steps.join(' · '), PLAN_LINE)}`)
  }
}

function startRun($: EngineInterface, state: State, id: string, plan: string, now: number): Run {
  const run: Run = {
    id,
    plan,
    startedAt: now,
    seenAt: now,
    total: 0,
    current: 0,
    phases: new Map(),
    commits: 0,
    shown: new Set(),
    steps: [],
  }

  run.ticker = $.clock.every(TICK_MS, () => {
    void refresh($, run).catch(() => {})
  })
  state.runs.set(id, run)

  return run
}

// Reads a delegation's `description` for the phase it belongs to.
function place(run: Run, description: string, now: number): void {
  const match = POSITION.exec(description)

  if (match === null) {
    return
  }

  const n = Number(match[2])

  run.total = Number(match[3])
  run.current = n

  if (!run.phases.has(n)) {
    run.phases.set(n, {
      n,
      title: (match[4] ?? '').trim() || `phase ${n}`,
      startedAt: now,
      reviews: 0,
      findings: 0,
      rulings: 0,
      notes: [],
    })
  }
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
    startRun($, state, agentId, info.description, now)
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
  const run = state.runs.get(entry.run)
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

  if (run === undefined || !Array.isArray(rows) || rows.length === 0) {
    return
  }

  entry.cursor = rows.at(-1)?.uuid ?? entry.cursor

  for (const row of rows) {
    const text = row.role === 'assistant' ? lines(row.text) : []
    const first = text[0]

    if (first === undefined) {
      continue
    }

    if (entry.role === 'orchestrator') {
      const fresh = text.filter(line => !run.shown.has(line.trim()))

      fresh.forEach(line => run.shown.add(line.trim()))

      if (fresh.length > 0) {
        await flush($, run)
        await say($, run, `orchestrator: ${fresh[0] ?? ''}`, fresh.slice(1))
        note(run, `orchestrator: ${plain(fresh[0] ?? '')}`)
      }
    } else if (first === entry.reported) {
      // Its report, already shown when it came back.
      entry.reported = undefined
    } else if (run.worker !== undefined) {
      // A worker thinking aloud: the status line's, not the chat's.
      run.worker.last = clip(plain(first), LINE)
    }
  }

  await refresh($, run)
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

// The lines an edit added to the plan file. A box it ticked closes the phase
// that is open.
async function showEdit($: EngineInterface, run: Run, path: string, before: string, after: string): Promise<void> {
  const had = new Set(lines(before).map(line => line.trim()))
  const added = lines(after).filter(line => !had.has(line.trim()))

  if (added.length === 0) {
    return
  }

  await flush($, run)

  const phase = run.phases.get(run.current)
  const shownLines = added.slice(0, PLAN_LINES).map(line => clip(line.trim(), PLAN_LINE))

  if (added.length > PLAN_LINES) {
    shownLines.push(`… ${added.length - PLAN_LINES} more lines in the file`)
  }

  if (phase !== undefined && phase.doneAt === undefined && added.some(line => /^\s*- \[x\]/i.test(line))) {
    phase.doneAt = await $.clock.now()
    run.seenAt = phase.doneAt
    await say($, run, doneLine(run, phase), shownLines)
  } else {
    await say($, run, `wrote to ${path.split('/').slice(-2).join('/')}:`, shownLines)
  }
}

// The orchestrator's own command: told at once when it reaches outside the
// tree or is a wait, otherwise kept for the next line about the orchestrator.
async function ownCommand(
  $: EngineInterface,
  run: Run,
  command: string,
  described: string,
  result: string | undefined,
  hasFailed: boolean,
): Promise<void> {
  const what = clip(plain(described === '' ? command : described), LINE)
  const hasCommitted = !hasFailed && /\bgit\b[^|;&\n]*\bcommit\b/.test(command)
  const found = hasCommitted ? COMMITTED.exec(result ?? '') : null
  const commit = found?.[1] ?? found?.[2]
  const phase = run.phases.get(run.current)

  if (hasCommitted) {
    run.commits += 1

    if (phase !== undefined && commit !== undefined) {
      phase.commit = commit
    }
  }

  if (OUTWARD.test(command)) {
    await flush($, run)
    await say($, run, `orchestrator: ${what}${commit === undefined ? '' : ` · ${commit}`}${hasFailed ? ' · failed' : ''}`)
  } else if (!WAITING.test(command)) {
    run.steps.push(what)
  }
}

export const register: Register = on => {
  const state: State = { followed: new Map(), ignored: new Set(), runs: new Map() }

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      return next(e)
    }

    try {
      if (e.text.includes(MARKER) && !state.followed.has(e.agentId)) {
        const now = await $.clock.now()
        const plan = /^Run: *(\S+)/m.exec(e.text)?.[1] ?? ''
        const run = startRun($, state, e.agentId, plan, now)

        state.followed.set(e.agentId, entryFor('orchestrator', ORCHESTRATOR, plan, e.agentId, now))
        state.ignored.clear()
        $.ui.log(`following ${plan || 'the run'}: each handoff appears here, and the line under the prompt says where it stands`)
        $.ui.log('    a message you type now waits until the run ends, and your session answers it, not the run')
        await refresh($, run)

        return next(e)
      }

      const entry = await follow($, state, e.agentId)
      const run = entry === undefined ? undefined : state.runs.get(entry.run)

      if (entry?.role === 'worker' && run !== undefined) {
        const now = await $.clock.now()
        const model = run.brief?.model ?? ''
        const label = `${entry.type}${model === '' ? '' : ` (${model})`}`
        const title = POSITION.exec(entry.description)?.[4]?.trim() || entry.description
        const round = entry.rounds > 0 ? `, round ${entry.rounds + 1}` : ''

        entry.startedAt = now
        entry.rounds += 1
        place(run, entry.description, now)
        run.worker = { label, startedAt: now, last: '' }
        run.doing = undefined
        await say(
          $,
          run,
          `→ ${label}${round} · ${title}`,
          run.brief === undefined || run.brief.opening === '' ? [] : [`brief: ${run.brief.opening}`],
        )
        note(run, `→ ${label}${round}`)
        run.brief = undefined
        await refresh($, run)
      }
    } catch {
      // The run goes on without its line.
    }

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool)
    let run: Run | undefined
    let isDelegation = false

    try {
      if (e.agentId !== undefined) {
        const isOrchestrator = state.followed.get(e.agentId)?.role === 'orchestrator'

        isDelegation = isOrchestrator && DELEGATING.has(tool)

        const entry = await follow($, state, e.agentId, isOrchestrator ? e.tool_use_id : undefined)

        run = entry?.role === 'orchestrator' ? state.runs.get(entry.run) : undefined
      }

      if (run !== undefined && isDelegation) {
        await flush($, run)
        run.brief = {
          model: field(e, 'model'),
          opening: clip(plain(field(e, 'prompt') || field(e, 'message')), BRIEF),
        }
      } else if (run !== undefined && tool === 'Bash') {
        const command = field(e, 'command')

        run.doing = clip(plain(field(e, 'description') || command), LINE)

        if (WAITING.test(command)) {
          await flush($, run)
          await say($, run, `orchestrator waits: ${run.doing}`)
        }

        await refresh($, run)
      }
    } catch {
      // The call goes on without its line.
    }

    const ran = await next(e)

    if (run === undefined || ran.deny !== undefined) {
      return ran
    }

    try {
      if (tool === 'Bash') {
        await ownCommand($, run, field(e, 'command'), field(e, 'description'), ran.text, ran.isError === true)
        await refresh($, run)
      } else if (tool === 'Edit' && ran.isError !== true) {
        await showEdit($, run, field(e, 'file_path'), field(e, 'old_string'), field(e, 'new_string'))
        await refresh($, run)
      }
    } catch {
      // The result goes back without its line.
    }

    // A worker's report is in the orchestrator's hands: ask for its reading of
    // it in words. A delegation the harness put in the background has no
    // report yet, and the skill ends the run there.
    if (isDelegation && ran.isError !== true && !(ran.text ?? '').includes('Async agent launched')) {
      return { ...ran, context: [...(ran.context ?? []), NUDGE] }
    }

    return ran
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    try {
      const entry = state.followed.get(e.agentId)
      const run = entry === undefined ? undefined : state.runs.get(entry.run)

      if (entry?.role === 'worker' && run !== undefined) {
        const report = lines(e.text)

        // Its last message is the report: shown once, under the line below.
        entry.reported = report[0]
        await follow($, state, e.agentId)

        const now = await $.clock.now()
        const outcome = e.status === 'completed' ? 'back' : e.status
        const label = run.worker?.label ?? entry.type
        const told = digest(entry.type, report, run.phases.get(run.current))

        run.worker = undefined
        await say($, run, `← ${label} ${outcome} after ${span(now - entry.startedAt)}`, told)
        note(run, `← ${label} ${outcome} after ${span(now - entry.startedAt)}: ${told[0] ?? ''}`)
        await refresh($, run)
      } else if (entry?.role === 'orchestrator' && run !== undefined) {
        await flush($, run)
        run.current = 0
        await say($, run, `run ${e.status === 'completed' ? 'ended' : e.status} · ${finished(run).length} phases checked off, ${run.commits} commits · its report follows`)
        run.ticker?.cancel()
        $.ui.status(undefined)

        for (const [id, other] of state.followed) {
          if (other.run === entry.run) {
            state.followed.delete(id)
          }
        }

        state.runs.delete(entry.run)
        $.ui.invalidate('ui.render')
      }
    } catch {
      // The report goes on without its line.
    }

    return next(e)
  })

  // What the user types while a run is going is queued for their own session:
  // the orchestrator never reads it. Say so when it is typed, not at the end.
  on('prompt.submit', async ($, e, next) => {
    try {
      const run = [...state.runs.values()].at(-1)
      const isTyped = e.origin.kind === 'composer' || e.origin.kind === 'bridge'

      if (run !== undefined && isTyped && e.command === undefined && e.isMeta !== true) {
        await say($, run, 'your message waits until the run ends: your session answers it then, on its own model')
        $.ui.log('    the orchestrator cannot read it. For the run itself: /run-plan <plan-file> <instruction>, once this run is over')
      }
    } catch {
      // The prompt goes on without its line.
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => {
    const run = [...state.runs.values()].at(-1)

    if (run === undefined || e.props.hasSurvey) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)
    const width = Math.max(20, e.props.bodyColumns)

    // One Text to a row: `h` is typed for any tag, the hook for an element.
    return h(
      Box,
      { flexDirection: 'column' },
      ...band(run).map((row, index) => h(Text, { dimColor: index > 0 && !row.startsWith('▶') }, clip(row, width))),
    ) as RenderElement
  }).catch(($, e, next) => next(e))
}
