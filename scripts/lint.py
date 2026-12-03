#!/usr/bin/env python3
"""Repo lint — the repository's own contracts as checks, so drift fails CI.

- every agent and skill carries the frontmatter its role requires
- the two read-only agents keep `permissionMode: plan` and a `tools:` allowlist
- the two worker agents declare no `tools:` — an allowlist hides every MCP server
- neither orchestrator skill disallows a tool a worker needs — a skill's
  `disallowed-tools` reaches every subagent it spawns
- run-plan stays a foreground fork onto plan-orchestrator, and points at a
  section of execute-plan that exists
- plan-orchestrator withholds `Write` through its own `disallowedTools`, the one
  place a restriction stays on the orchestrator
- run-plan's run log (the mod beside SKILL.md) parses, names a module that
  exists, recognises a run by a line the skill's text still opens with, and
  carries the plugin's version; the plugin's own hooks.json names the same
  module
- the two read-only agents declare no `maxTurns` — a cap that fires cuts off the
  turn that writes the report (docs/design.md)
- the plugin manifests and the settings snippet parse as JSON
- the status-line script the settings snippet points at exists
- every relative markdown link points at a file that exists

Standard library only. Exit 1 on any finding.
"""

import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

READONLY_AGENTS = {"planning-researcher", "plan-reviewer"}
WORKER_AGENTS = {"implementer", "quick-implementer"}
ORCHESTRATOR_AGENT = "plan-orchestrator"

# The two skills that delegate to the workers.
ORCHESTRATOR_SKILLS = {"execute-plan", "run-plan"}

# The heading run-plan tells its orchestrator to skip in execute-plan's file.
SESSION_SECTION = "## In this session"

# What a worker changes files and runs checks with. A skill's `disallowed-tools`
# reaches every subagent spawned while the skill is active, so an orchestrator
# skill must not name any of these (docs/gotchas.md).
WORKER_TOOLS = r"\b(Write|Edit|NotebookEdit|Bash)\b"

problems = []


def problem(path, msg):
    """Record one finding against a repo-relative path."""
    problems.append(f"{os.path.relpath(path, ROOT)}: {msg}")


def frontmatter(path):
    """Parse the flat `key: value` block between the first two `---` fences."""
    with open(path, encoding="utf-8") as fh:
        lines = fh.read().splitlines()
    if not lines or lines[0].strip() != "---":
        return None
    fm = {}
    for line in lines[1:]:
        if line.strip() == "---":
            return fm
        m = re.match(r"^([A-Za-z][A-Za-z-]*):\s*(.*)$", line)
        if m:
            fm[m.group(1)] = m.group(2).strip()
    return None  # unterminated


def check_agent(path):
    """An agent must carry its role's frontmatter contract."""
    name = os.path.basename(path)[: -len(".md")]
    fm = frontmatter(path)
    if fm is None:
        problem(path, "missing or unterminated frontmatter")
        return
    for key in ("name", "description", "model"):
        if not fm.get(key):
            problem(path, f"frontmatter lacks {key}:")
    if name in READONLY_AGENTS and not fm.get("tools"):
        problem(path, "read-only agent without a tools: allowlist")
    if name in WORKER_AGENTS and "tools" in fm:
        problem(path, "worker agent declares tools: — it would lose every MCP server; inherit instead")
    if fm.get("name") and fm["name"] != name:
        problem(path, f"name: {fm['name']!r} does not match filename {name!r}")
    if name in READONLY_AGENTS and fm.get("permissionMode") != "plan":
        problem(path, "read-only agent without permissionMode: plan")
    if name in READONLY_AGENTS and "maxTurns" in fm:
        problem(path, "read-only agent declares maxTurns: — a cap that fires cuts off its report")
    if name == ORCHESTRATOR_AGENT:
        withheld = set(re.findall(r"[A-Za-z_]+", fm.get("disallowedTools", "")))
        if not {"Write", "NotebookEdit"} <= withheld:
            problem(path, "plan-orchestrator must withhold Write and NotebookEdit in disallowedTools")
        needed = sorted(withheld & {"Agent", "Edit", "Bash", "Read"})
        if needed:
            problem(path, f"plan-orchestrator withholds {', '.join(needed)} — it delegates, edits the plan file and reads diffs with those")
        if "tools" in fm:
            problem(path, "plan-orchestrator declares tools: — an allowlist drops Agent, SendMessage and every MCP server unless each is listed; use disallowedTools")


def body(path):
    """Everything after the frontmatter."""
    with open(path, encoding="utf-8") as fh:
        text = fh.read()
    parts = text.split("\n---\n", 1)
    return parts[1] if text.startswith("---") and len(parts) == 2 else text


def check_skill(path):
    """A skill must stay pinned and gated; an orchestrator skill must not disarm its workers."""
    name = os.path.basename(os.path.dirname(path))
    fm = frontmatter(path)
    if fm is None:
        problem(path, "missing or unterminated frontmatter")
        return
    for key in ("name", "description", "model", "effort"):
        if not fm.get(key):
            problem(path, f"frontmatter lacks {key}:")
    if fm.get("disable-model-invocation") != "true":
        problem(path, "lacks disable-model-invocation: true — the body would load in every session")
    denied = sorted(set(re.findall(WORKER_TOOLS, fm.get("disallowed-tools", ""))))
    if name in ORCHESTRATOR_SKILLS and denied:
        problem(
            path,
            f"{name} disallows {', '.join(denied)} — a skill's disallowed-tools "
            "reaches the workers it delegates to, so they lose it too",
        )
    if name == "run-plan":
        check_forked_skill(path, fm)
    if name == "make-plan" and not fm.get("allowed-tools"):
        problem(path, "make-plan must declare allowed-tools")


def check_forked_skill(path, fm):
    """run-plan must stay a foreground fork onto the orchestrator agent."""
    if fm.get("context") != "fork":
        problem(path, "run-plan lacks context: fork — it would run in the planning session's own context")
    if fm.get("background") != "false":
        problem(path, "run-plan lacks background: false — a backgrounded fork gets the narrower background tool set")
    if fm.get("agent") != ORCHESTRATOR_AGENT:
        problem(path, f"run-plan must name agent: {ORCHESTRATOR_AGENT} — the agent file is what withholds Write")
    elif not os.path.isfile(os.path.join(ROOT, "agents", ORCHESTRATOR_AGENT + ".md")):
        problem(path, f"run-plan names agent: {ORCHESTRATOR_AGENT}, which agents/ does not ship")
    text = body(path)
    procedure = os.path.join(ROOT, "skills", "execute-plan", "SKILL.md")
    if "${CLAUDE_SKILL_DIR}/../execute-plan/SKILL.md" not in text:
        problem(path, "run-plan no longer points at ${CLAUDE_SKILL_DIR}/../execute-plan/SKILL.md — the procedure has one home")
    if f"`{SESSION_SECTION}`" not in text:
        problem(path, f"run-plan does not name the `{SESSION_SECTION}` section its orchestrator skips")
    try:
        with open(procedure, encoding="utf-8") as fh:
            headings = [line.rstrip() for line in fh]
    except OSError:
        headings = []
    if SESSION_SECTION not in headings:
        problem(procedure, f"lacks the `{SESSION_SECTION}` heading run-plan tells its orchestrator to skip")


def check_run_log(skill_dir):
    """The mod in run-plan's folder must load and still recognise the skill's run."""
    manifest = os.path.join(skill_dir, ".claude-plugin", "plugin.json")
    hooks = os.path.join(skill_dir, "hooks", "hooks.json")
    for f in (manifest, hooks):
        check_json(f)
    try:
        with open(hooks, encoding="utf-8") as fh:
            modules = json.load(fh).get("modules") or []
        with open(manifest, encoding="utf-8") as fh:
            version = json.load(fh).get("version")
        with open(os.path.join(ROOT, ".claude-plugin", "plugin.json"), encoding="utf-8") as fh:
            released = json.load(fh).get("version")
    except (OSError, ValueError):
        return  # check_json reports it
    if version != released:
        problem(manifest, f"version {version!r} differs from the plugin's {released!r} — the run log ships with the skill")
    if len(modules) != 1:
        problem(hooks, "modules must name exactly one hooks module")
        return
    module = os.path.normpath(os.path.join(os.path.dirname(hooks), modules[0]))
    try:
        with open(module, encoding="utf-8") as fh:
            source = fh.read()
    except OSError:
        problem(hooks, f"names {modules[0]}, which does not exist")
        return
    skill = os.path.join(skill_dir, "SKILL.md")
    marker = re.search(r"^const MARKER = '([^']+)'", source, re.M)
    if not marker:
        problem(module, "no MARKER constant — it is how the run log recognises a /run-plan fork")
    elif marker.group(1) not in body(skill):
        problem(module, f"MARKER {marker.group(1)!r} is not in run-plan's text — the run log would follow no run")
    agent = re.search(r"^const ORCHESTRATOR = '([^']+)'", source, re.M)
    if not agent or agent.group(1) != ORCHESTRATOR_AGENT:
        problem(module, f"ORCHESTRATOR must be '{ORCHESTRATOR_AGENT}', the agent run-plan forks onto")
    # A plugin is not searched for a mod in its skills, so the plugin's own
    # hooks.json has to name the same module.
    root_hooks = os.path.join(ROOT, "hooks", "hooks.json")
    check_json(root_hooks)
    try:
        with open(root_hooks, encoding="utf-8") as fh:
            named = json.load(fh).get("modules") or []
    except (OSError, ValueError):
        return
    resolved = [os.path.normpath(os.path.join(os.path.dirname(root_hooks), m)) for m in named]
    if resolved != [module]:
        problem(root_hooks, "must name skills/run-plan/hooks/register.ts and nothing else — the plugin path loads the run log from here")


def check_json(path):
    """A required JSON manifest must exist and parse."""
    try:
        with open(path, encoding="utf-8") as fh:
            json.load(fh)
    except FileNotFoundError:
        problem(path, "required JSON file is missing")
    except (OSError, ValueError) as e:
        problem(path, f"cannot read or parse JSON: {e}")


def check_settings_snippet(path):
    """The snippet's status-line command must name a script this repo ships."""
    try:
        with open(path, encoding="utf-8") as fh:
            snippet = json.load(fh)
    except (OSError, ValueError):
        return  # check_json reports it
    command = (snippet.get("subagentStatusLine") or {}).get("command", "")
    m = re.search(r"\.claude/plan-and-execute/([\w.-]+)", command)
    if not m:
        problem(path, "subagentStatusLine does not point into .claude/plan-and-execute/")
    elif not os.path.isfile(os.path.join(ROOT, "scripts", m.group(1))):
        problem(path, f"subagentStatusLine names scripts/{m.group(1)}, which does not exist")


def check_links(path):
    """Every relative markdown link must point at an existing file."""
    with open(path, encoding="utf-8") as fh:
        text = fh.read()
    for m in re.finditer(r"\]\(([^)\s]+)\)", text):
        href = m.group(1)
        if href.startswith(("http://", "https://", "mailto:", "#")):
            continue
        target = href.split("#", 1)[0]
        if not target:
            continue
        resolved = os.path.normpath(os.path.join(os.path.dirname(path), target))
        if not os.path.isfile(resolved):
            problem(path, f"relative link target missing: {href}")


def main():
    """Run every check; exit 1 if anything was found."""
    import glob

    for f in sorted(glob.glob(os.path.join(ROOT, "agents", "*.md"))):
        check_agent(f)
    for f in sorted(glob.glob(os.path.join(ROOT, "skills", "*", "SKILL.md"))):
        check_skill(f)
    for f in (
        os.path.join(ROOT, ".claude-plugin", "plugin.json"),
        os.path.join(ROOT, ".claude-plugin", "marketplace.json"),
        os.path.join(ROOT, "templates", "settings.snippet.json"),
    ):
        check_json(f)
    check_settings_snippet(os.path.join(ROOT, "templates", "settings.snippet.json"))
    check_run_log(os.path.join(ROOT, "skills", "run-plan"))
    for f in sorted(
        glob.glob(os.path.join(ROOT, "docs", "*.md"))
        + glob.glob(os.path.join(ROOT, "templates", "*.md"))
        + [os.path.join(ROOT, "README.md")]
    ):
        check_links(f)

    for p in problems:
        print(p)
    if problems:
        print(f"\n{len(problems)} problem(s).")
        return 1
    print("lint: clean")
    return 0


if __name__ == "__main__":
    sys.exit(main())
