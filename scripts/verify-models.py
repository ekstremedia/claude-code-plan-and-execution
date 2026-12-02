#!/usr/bin/env python3
"""Show which model a skill invocation actually ran on, from a session transcript.

The authoritative record of a skill's pin is the `command_permissions`
attachment the harness writes when the skill is invoked. The `model` field on
assistant messages is not that record: up to 2.1.239 it logged the session's
configured model regardless of the pin, and on 2.1.259 it logged the effective
model.

A skill's `model:`/`effort:` pin also only applies for the current turn. A
backgrounded subagent's completion arrives as a `task-notification` user record,
which starts a new turn on the session model at the session effort — so the
script watches the top-level `effort` field (present on every assistant record)
and reports the first record where the pin was lost.

Also sums token usage per tier: the main thread from the session transcript,
and each worker from its own transcript under `<session>/subagents/`, grouped
by the `agentType` in the adjacent `.meta.json`. Usage on a streamed message
grows across its records, so records are deduplicated by message id and the
last one wins. Output tokens include thinking tokens.

A streamed message is also written as several records, each repeating the
blocks it has so far — so delegations are counted once per `tool_use` id, not
once per record. The same `.meta.json` carries `requestShape`, which says
whether the worker ran in the foreground or the background; a backgrounded
worker of ours is reported, because its completion is what drops the pin.

A forked skill (`context: fork`, which is how `/run-plan` starts its
orchestrator) leaves no `command_permissions` record: the main transcript holds
the typed command and the fork's report, and nothing in between. Its run is a
subagent transcript whose first user record is the skill's text, so that is
where the script reads the orchestrator's model, effort and delegations.

Usage:
  verify-models.py                    sweep ~/.claude/projects/
  verify-models.py SESSION.jsonl ...  inspect specific transcripts
  verify-models.py --all              sweep, including sessions with no model pin

Standard library only; `jq` is not assumed.
"""

import glob
import json
import os
import sys
from collections import Counter

OURS = {
    "implementer",
    "quick-implementer",
    "plan-reviewer",
    "planning-researcher",
    "plan-orchestrator",
}
# A forked skill's text reaches its subagent behind this line, which names the
# skill's directory.
FORKED_SKILL_PREFIX = "Base directory for this skill: "
# The forked skill that is an orchestrator, and the agent it should run as.
# When its `agent:` line does not resolve it runs as general-purpose instead,
# with nothing withheld.
FORKED_ORCHESTRATORS = {"run-plan": "plan-orchestrator"}
# Search agents that inherit the session model — using one for breadth-first
# research defeats the cheap researcher tier.
INHERITS_SESSION_MODEL = {"Explore", "general-purpose", "Plan"}

USAGE_KEYS = (
    "input_tokens",
    "output_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
)


def sum_usage(usage_by_id):
    """Collapse {message id: last-seen usage} into one totals dict."""
    totals = dict.fromkeys(USAGE_KEYS, 0)
    for u in usage_by_id.values():
        for k in USAGE_KEYS:
            v = u.get(k)
            if isinstance(v, (int, float)):
                totals[k] += int(v)
    return totals


def fmt_tok(n):
    """Format a token count as 999, 9.9k, 9.9M, 99M."""
    if n >= 10_000_000:
        return f"{n / 1_000_000:.0f}M"
    if n >= 1_000_000:
        return f"{n / 1_000_000:.1f}M"
    if n >= 1_000:
        return f"{n / 1_000:.1f}k"
    return str(n)


def usage_line(t):
    """One aligned out/in/cache line for a usage totals dict."""
    return (
        f"out {fmt_tok(t['output_tokens']):>7}   "
        f"in {fmt_tok(t['input_tokens']):>7}   "
        f"cache-read {fmt_tok(t['cache_read_input_tokens']):>7}   "
        f"cache-new {fmt_tok(t['cache_creation_input_tokens']):>7}"
    )


def forked_skill_name(content):
    """The skill a subagent's first user record carries, or None."""
    if isinstance(content, list):
        content = " ".join(
            b.get("text", "") for b in content if isinstance(b, dict)
        )
    if not isinstance(content, str) or not content.startswith(FORKED_SKILL_PREFIX):
        return None
    first_line = content[len(FORKED_SKILL_PREFIX):].splitlines()[0].strip()
    return os.path.basename(first_line.rstrip("/")) or None


def subagent_types(path):
    """The agent types under <session>/subagents/, read from meta.json alone."""
    base = path[:-len(".jsonl")] if path.endswith(".jsonl") else path
    types = set()
    for meta_path in glob.glob(os.path.join(base, "subagents", "agent-*.meta.json")):
        try:
            with open(meta_path) as mh:
                meta = json.load(mh)
        except (OSError, ValueError):
            continue
        if isinstance(meta, dict) and meta.get("agentType"):
            types.add(meta["agentType"])
    return types


def scan_subagents(path):
    """Aggregate per-agent-type token usage from <session>/subagents/.

    Each subagent transcript is one worker run; the adjacent
    `agent-<id>.meta.json` names its agentType and, on versions that write it,
    its requestShape (`foreground` or `background`). The subagent transcript's
    own usage records are the worker's spend, which never appears in the parent
    transcript.

    A transcript whose first user record is a skill's text is a forked skill
    run. It gets its own entry, keyed `<agentType> ← /<skill>`, carrying the
    efforts it ran at and the delegations it made.
    """
    base = path[:-len(".jsonl")] if path.endswith(".jsonl") else path
    out = {}
    for sub in sorted(glob.glob(os.path.join(base, "subagents", "agent-*.jsonl"))):
        atype = None
        shape = None
        try:
            with open(sub[: -len(".jsonl")] + ".meta.json") as mh:
                meta = json.load(mh)
            if isinstance(meta, dict):
                atype = meta.get("agentType")
                shape = meta.get("requestShape")
        except (OSError, ValueError):
            pass
        atype = atype or "<no meta.json>"

        usage_by_id = {}
        models = Counter()
        efforts = []
        delegations = Counter()
        seen_tool_use_ids = set()
        skill = None
        first_user_seen = False
        try:
            fh = open(sub, errors="replace")
        except OSError:
            continue
        with fh:
            for line in fh:
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(rec, dict):
                    continue
                msg = rec.get("message")
                if not isinstance(msg, dict):
                    continue
                if rec.get("type") == "user" and not first_user_seen:
                    first_user_seen = True
                    skill = forked_skill_name(msg.get("content"))
                    continue
                if rec.get("type") != "assistant":
                    continue
                if msg.get("model"):
                    models[msg["model"]] += 1
                effort = rec.get("effort")
                if effort and effort not in efforts:
                    efforts.append(effort)
                u = msg.get("usage")
                if isinstance(u, dict) and msg.get("id"):
                    usage_by_id[msg["id"]] = u
                for block in msg.get("content") or []:
                    if isinstance(block, dict) and block.get("name") == "Agent":
                        block_id = block.get("id")
                        if block_id:
                            if block_id in seen_tool_use_ids:
                                continue
                            seen_tool_use_ids.add(block_id)
                        inp = block.get("input") or {}
                        delegations[inp.get("subagent_type") or "?"] += 1

        entry = out.setdefault(
            f"{atype} ← /{skill}" if skill else atype,
            {
                "runs": 0,
                "usage": dict.fromkeys(USAGE_KEYS, 0),
                "models": Counter(),
                "shapes": Counter(),
                "agent_type": atype,
                "forked_skill": skill,
                "efforts": [],
                "delegations": Counter(),
            },
        )
        entry["runs"] += 1
        entry["models"].update(models)
        entry["efforts"].extend(e for e in efforts if e not in entry["efforts"])
        entry["delegations"].update(delegations)
        if shape:
            entry["shapes"][shape] += 1
        for k, v in sum_usage(usage_by_id).items():
            entry["usage"][k] += v
    return out


def unqualify(name):
    """`plan-and-execute:implementer` -> `implementer`."""
    return name.rsplit(":", 1)[-1]


def scan(path):
    """Return a summary dict for one transcript, or None if unreadable."""
    invocations = []
    delegations = Counter()
    logged_models = Counter()
    usage_by_id = {}
    cwd = None
    first_ts = None
    task_notifications = 0
    pin_drops = []
    # A streamed assistant message is written as several records that repeat
    # its blocks, so one delegation shows up more than once. Count per id.
    seen_tool_use_ids = set()
    # Pin tracking: a command_permissions record arms the watch, the next
    # assistant record sets the baseline, and the first record whose effort or
    # model differs from it is where the pin was lost.
    baseline = None
    watching = False
    last_user_kind = None

    try:
        fh = open(path, errors="replace")
    except OSError:
        return None

    with fh:
        for line in fh:
            if '"' not in line:
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if not isinstance(rec, dict):
                continue

            cwd = cwd or rec.get("cwd")
            first_ts = first_ts or rec.get("timestamp")

            att = rec.get("attachment")
            if isinstance(att, dict) and att.get("type") == "command_permissions":
                invocations.append(
                    {
                        "model": att.get("model"),
                        "tools": att.get("allowedTools") or [],
                        "ts": rec.get("timestamp"),
                    }
                )
                if att.get("model"):
                    baseline = None
                    watching = True

            if rec.get("type") == "user":
                origin = rec.get("origin")
                kind = origin.get("kind") if isinstance(origin, dict) else None
                last_user_kind = kind
                if kind == "task-notification":
                    task_notifications += 1

            msg = rec.get("message")
            if not isinstance(msg, dict):
                continue

            if rec.get("type") == "assistant" and not rec.get("isSidechain"):
                if watching:
                    state = (rec.get("effort"), msg.get("model"))
                    if baseline is None:
                        baseline = state
                    elif state != baseline:
                        pin_drops.append(
                            {
                                "from": baseline,
                                "to": state,
                                "ts": rec.get("timestamp"),
                                "after_notification":
                                    last_user_kind == "task-notification",
                            }
                        )
                        watching = False
                if msg.get("model"):
                    logged_models[msg["model"]] += 1
                u = msg.get("usage")
                if isinstance(u, dict) and msg.get("id"):
                    # A streamed message appears as several records whose
                    # usage grows; the last record for an id is the final one.
                    usage_by_id[msg["id"]] = u

            for block in msg.get("content") or []:
                if isinstance(block, dict) and block.get("name") == "Agent":
                    block_id = block.get("id")
                    if block_id:
                        if block_id in seen_tool_use_ids:
                            continue
                        seen_tool_use_ids.add(block_id)
                    inp = block.get("input") or {}
                    name = inp.get("subagent_type") or "?"
                    delegations[name] += 1

    return {
        "path": path,
        "cwd": cwd,
        "ts": first_ts,
        "invocations": invocations,
        "delegations": delegations,
        "logged_models": logged_models,
        "usage": sum_usage(usage_by_id),
        "task_notifications": task_notifications,
        "pin_drops": pin_drops,
    }


def interesting(summary):
    if any(i["model"] for i in summary["invocations"]):
        return True
    if any(unqualify(a) in OURS for a in summary["delegations"]):
        return True
    # A forked skill run leaves nothing of ours in the main transcript; its
    # orchestrator and workers show up only as subagent transcripts.
    return any(unqualify(a) in OURS for a in subagent_types(summary["path"]))


def report(summary):
    session = os.path.basename(summary["path"]).split(".")[0]
    head = f"=== {session[:8]}"
    if summary["cwd"]:
        head += f"  {summary['cwd']}"
    if summary["ts"]:
        head += f"  {summary['ts'][:16]}"
    print(head)

    if summary["invocations"]:
        print("  skill invocations (command_permissions — authoritative):")
        for inv in summary["invocations"]:
            model = inv["model"] or "<none — skill declares no model:>"
            # A skill's allowed-tools pre-approves; it restricts nothing. An
            # empty list is a skill that grants nothing, not an open one.
            tools = ", ".join(inv["tools"]) if inv["tools"] else "<none pre-approved>"
            when = (inv["ts"] or "")[11:16]
            print(f"    {when}  model={model}")
            print(f"           allowedTools={tools}")
    else:
        print("  skill invocations: none")

    subagents = scan_subagents(summary["path"])
    forked = {k: e for k, e in subagents.items() if e["forked_skill"]}
    workers = {k: e for k, e in subagents.items() if not e["forked_skill"]}

    if forked:
        print("  forked skill runs (subagent transcript — the pin is the subagent's own):")
        for entry in forked.values():
            models = ",".join(m for m, _ in entry["models"].most_common()) or "?"
            efforts = ",".join(entry["efforts"]) or "?"
            runs = f"  x{entry['runs']}" if entry["runs"] > 1 else ""
            print(
                f"    /{entry['forked_skill']} as {entry['agent_type']}{runs}"
                f"  model={models}  effort={efforts}"
            )

    if summary["delegations"]:
        parts = [
            f"{name} x{n}" for name, n in summary["delegations"].most_common()
        ]
        print("  delegations: " + ", ".join(parts))
    for entry in forked.values():
        if entry["delegations"]:
            parts = [
                f"{name} x{n}" for name, n in entry["delegations"].most_common()
            ]
            print(f"  delegations from /{entry['forked_skill']}: " + ", ".join(parts))

    if summary.get("task_notifications"):
        print(
            f"  task-notifications: {summary['task_notifications']} "
            f"(each one starts a new turn)"
        )

    shapes = Counter()
    for entry in subagents.values():
        shapes.update(entry["shapes"])
    if shapes:
        print(
            "  worker request shape (meta.json): "
            + ", ".join(f"{shape} x{n}" for shape, n in shapes.most_common())
        )

    warnings = []
    for entry in forked.values():
        skill, atype = entry["forked_skill"], entry["agent_type"]
        expected = FORKED_ORCHESTRATORS.get(skill)
        if expected and unqualify(atype) != expected:
            warnings.append(
                f"/{skill} ran as {atype}, not {expected} — its agent: line did "
                f"not resolve (a plugin install, or a missing agent file), so "
                f"Write was not withheld from the orchestrator"
            )
        if expected and (len(entry["models"]) > 1 or len(entry["efforts"]) > 1):
            warnings.append(
                f"/{skill} did not hold one model and effort: "
                f"{','.join(m for m, _ in entry['models'].most_common())} at "
                f"{','.join(entry['efforts'])}"
            )
    for entry in workers.values():
        atype = entry["agent_type"]
        n = entry["shapes"].get("background", 0)
        if n and unqualify(atype) in OURS:
            warnings.append(
                f"{atype} ran in the background x{n} — its completion starts a "
                f"new turn at the session model/effort; set "
                f"CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 in the project settings env"
            )
    delegated = Counter(summary["delegations"])
    for entry in forked.values():
        delegated.update(entry["delegations"])
    for name, n in delegated.items():
        if name in INHERITS_SESSION_MODEL:
            warnings.append(
                f"{name} x{n} inherits the session model — a research delegation "
                f"here bypasses planning-researcher and runs at planner rates"
            )
        if ":" in name and unqualify(name) in OURS:
            warnings.append(
                f"{name} is the plugin copy — plugin agents drop permissionMode, "
                f"so a read-only agent is only prompt-enforced"
            )
    for drop in summary.get("pin_drops", []):
        (from_effort, from_model), (to_effort, to_model) = drop["from"], drop["to"]
        changed = []
        if from_effort != to_effort:
            changed.append(f"effort {from_effort}→{to_effort}")
        if from_model != to_model:
            changed.append(f"model {from_model}→{to_model}")
        cause = (
            "following a task-notification"
            if drop["after_notification"]
            else "with no task-notification immediately before it"
        )
        warnings.append(
            f"{' ('.join(changed)}{')' if len(changed) > 1 else ''} at "
            f"{(drop['ts'] or '')[11:16]} {cause} — the skill pin was dropped; "
            f"the rest of the run ran at the session model/effort"
        )
    for w in warnings:
        print(f"  WARNING: {w}")

    main_usage = summary.get("usage") or {}
    if main_usage.get("output_tokens") or subagents:
        print("  tokens (usage records, deduped by message id; out includes thinking):")
        width = max(
            [len("main thread")]
            + [len(f"{t} x{e['runs']}") for t, e in subagents.items()]
        )
        print(f"    {'main thread':<{width}}   {usage_line(main_usage)}")
        worker_out = 0
        orchestrator_out = 0
        # A forked skill run is the orchestrator, not a worker: list it first
        # and keep it out of the worker share.
        for atype, entry in sorted(
            subagents.items(),
            key=lambda kv: (not kv[1]["forked_skill"], -kv[1]["usage"]["output_tokens"]),
        ):
            label = f"{atype} x{entry['runs']}"
            models = ",".join(m for m, _ in entry["models"].most_common())
            print(
                f"    {label:<{width}}   {usage_line(entry['usage'])}"
                + (f"   [{models}]" if models else "")
            )
            if entry["forked_skill"]:
                orchestrator_out += entry["usage"]["output_tokens"]
            else:
                worker_out += entry["usage"]["output_tokens"]
        total_out = worker_out + orchestrator_out + main_usage.get("output_tokens", 0)
        if worker_out and total_out:
            print(
                f"    worker share of output tokens: "
                f"{100 * worker_out / total_out:.0f}%"
            )

    if summary["logged_models"]:
        shown = ", ".join(
            f"{m} x{n}" for m, n in summary["logged_models"].most_common()
        )
        print(f"  message.model (version-dependent, NOT the pin record): {shown}")
    print()


def main(argv):
    args = [a for a in argv if not a.startswith("-")]
    flags = {a for a in argv if a.startswith("-")}

    if "-h" in flags or "--help" in flags:
        print(__doc__.strip())
        return 0

    if args:
        paths = []
        for a in args:
            paths.extend(sorted(glob.glob(a)) or [a])
        show_all = True
    else:
        root = os.path.expanduser("~/.claude/projects")
        paths = sorted(glob.glob(os.path.join(root, "*", "*.jsonl")))
        show_all = "--all" in flags
        if not paths:
            print(f"no transcripts under {root}", file=sys.stderr)
            return 1

    shown = 0
    for path in paths:
        summary = scan(path)
        if summary is None:
            print(f"unreadable: {path}", file=sys.stderr)
            continue
        if show_all or interesting(summary):
            report(summary)
            shown += 1

    if not shown:
        print("no sessions with a model-pinned skill invocation found.")
        print("re-run with --all to list every session.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
