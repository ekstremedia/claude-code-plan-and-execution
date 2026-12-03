#!/usr/bin/env bash
#
# Assert that a plan-and-execute install is actually wired — the checkable
# gotchas as assertions instead of prose.
#
#   scripts/doctor.sh /path/to/project            check an installed project
#   scripts/doctor.sh /path/to/project --probe    also RUN the bin/ wrappers
#                                                 with no argument and an empty
#                                                 argument, expecting a refusal
#
# Without --probe the wrapper check is static (present, executable). --probe
# executes them; a conforming wrapper refuses in milliseconds, but a broken one
# may start the full suite — run it when that is acceptable.
#
# Exit code: 0 if no FAIL (warnings allowed), 1 otherwise.
# Needs python3 for JSON; no jq.

set -uo pipefail
export LC_ALL=C

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

TARGET=""
PROBE=0
for arg in "$@"; do
  case "$arg" in
    --probe) PROBE=1 ;;
    -h|--help)
      sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    -*) echo "unknown option: $arg" >&2; exit 2 ;;
    *)
      if [[ -n "$TARGET" ]]; then echo "more than one target given" >&2; exit 2; fi
      TARGET="$arg" ;;
  esac
done

if [[ -z "$TARGET" ]]; then
  echo "usage: $(basename "$0") <project-dir> [--probe]" >&2
  exit 2
fi
if [[ ! -d "$TARGET" ]]; then
  echo "not a directory: $TARGET" >&2
  exit 1
fi
TARGET="$(cd "$TARGET" && pwd)"

npass=0; nwarn=0; nfail=0
pass() { echo "  PASS  $*"; npass=$((npass + 1)); }
warn() { echo "  WARN  $*"; nwarn=$((nwarn + 1)); }
fail() { echo "  FAIL  $*"; nfail=$((nfail + 1)); }
info() { echo "  info  $*"; }

# jget <file> <python-expression over d> — prints the value, empty for
# null/missing, __ERR__ if the file is not valid JSON.
jget() {
  python3 - "$1" "$2" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    print("__ERR__"); raise SystemExit
try:
    # The expression is a literal from this script, not user input.
    v = eval(sys.argv[2], {"d": d})
except Exception:
    v = None
print("" if v in (None, False) else v)
PY
}

# frontmatter <file> — the lines between the first two `---` fences.
frontmatter() {
  awk '/^---[[:space:]]*$/ { n++; next } n == 1 { print } n >= 2 { exit }' "$1"
}

# The installed Claude Code version, empty if `claude` is not on PATH. Several
# checks below depend on it: behaviour this workflow leans on changed between
# versions.
CC_VERSION=""
if command -v claude >/dev/null 2>&1; then
  CC_VERSION="$(claude --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)"
fi

# version_lt <a> <b> — true if dotted version a sorts before b.
version_lt() {
  [[ "$1" != "$2" ]] && [[ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | head -1)" == "$1" ]]
}

# Managed (policy) settings live outside the home directory, per platform.
case "$(uname -s 2>/dev/null)" in
  Darwin) MANAGED="/Library/Application Support/ClaudeCode/managed-settings.json" ;;
  *)      MANAGED="/etc/claude-code/managed-settings.json" ;;
esac

READONLY_AGENTS="planning-researcher plan-reviewer"
WORKER_AGENTS="implementer quick-implementer"
CORE_AGENTS="$READONLY_AGENTS $WORKER_AGENTS"
CORE_SKILLS="make-plan execute-plan"
# /run-plan and the agent it forks onto arrived together, after the four agents
# and two skills above. An install from before them is complete without them.
ORCH_AGENT="plan-orchestrator"
FORK_SKILL="run-plan"
ALL_AGENTS="$CORE_AGENTS $ORCH_AGENT"
SKILLS="$CORE_SKILLS $FORK_SKILL"

echo "doctor: $TARGET"
echo "        (source repo: $SRC)"
echo

# ── 1. Subagent model overrides ──────────────────────────────────────────────
# Claude Code resolves a subagent's model in this order: the delegation's own
# `model` argument, the agent's `model:` frontmatter, CLAUDE_CODE_SUBAGENT_MODEL,
# the session model. So that variable is only a default for unpinned agents —
# since 2.1.251. Before that it came first and overrode every pin. What
# collapses the tiering now is CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1 (2.1.257+):
# with it on, every agent's `model:` is ignored.

force_at=""
model_at=""
[[ "${CLAUDE_CODE_SUBAGENT_MODEL_FORCE:-}" == "1" ]] && force_at="the environment"
[[ -n "${CLAUDE_CODE_SUBAGENT_MODEL:-}" ]] && model_at="the environment (=$CLAUDE_CODE_SUBAGENT_MODEL)"

for f in "$TARGET/.claude/settings.json" "$TARGET/.claude/settings.local.json" \
         "$HOME/.claude/settings.json" "$MANAGED"; do
  [[ -f "$f" && -r "$f" ]] || continue
  v="$(jget "$f" 'd.get("env", {}).get("CLAUDE_CODE_SUBAGENT_MODEL")')"
  if [[ "$v" == "__ERR__" ]]; then
    warn "$f is not valid JSON — could not inspect it"
    continue
  fi
  [[ -n "$v" ]] && model_at="$f (=$v)"
  v="$(jget "$f" 'str(d.get("env", {}).get("CLAUDE_CODE_SUBAGENT_MODEL_FORCE", "")) == "1"')"
  [[ -n "$v" && "$v" != "__ERR__" ]] && force_at="$f"
done

if [[ -n "$force_at" ]]; then
  fail "CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1 is set in $force_at — every agent's model: pin is ignored and the whole tiering runs on one model"
elif [[ -n "$model_at" && -n "$CC_VERSION" ]] && version_lt "$CC_VERSION" "2.1.251"; then
  fail "CLAUDE_CODE_SUBAGENT_MODEL is set in $model_at — on Claude Code $CC_VERSION (before 2.1.251) it overrides every model pin"
elif [[ -n "$model_at" ]]; then
  warn "CLAUDE_CODE_SUBAGENT_MODEL is set in $model_at — since 2.1.251 only a default for agents with no model: pin, so the pinned agents here keep theirs; before 2.1.251 it overrode every pin"
else
  pass "no subagent model override: CLAUDE_CODE_SUBAGENT_MODEL_FORCE and CLAUDE_CODE_SUBAGENT_MODEL are unset"
fi
if [[ -f "$MANAGED" && -r "$MANAGED" ]]; then
  v="$(jget "$MANAGED" 'bool(d.get("availableModels") or d.get("modelOverrides"))')"
  if [[ -n "$v" && "$v" != "__ERR__" ]]; then
    warn "managed settings define availableModels/modelOverrides — aliases can be remapped at policy level; verify with a transcript"
  fi
fi

# ── 2. What is installed, and by which path ──────────────────────────────────
# Local files and an enabled plugin must not both be active: plugin agents are
# namespaced, so both load, and the plugin copies have lost permissionMode.

core_agents=0
for a in $CORE_AGENTS; do
  [[ -f "$TARGET/.claude/agents/$a.md" ]] && core_agents=$((core_agents + 1))
done
core_skills=0
for s in $CORE_SKILLS; do
  [[ -f "$TARGET/.claude/skills/$s/SKILL.md" ]] && core_skills=$((core_skills + 1))
done
fork_agent=0
[[ -f "$TARGET/.claude/agents/$ORCH_AGENT.md" ]] && fork_agent=1
fork_skill=0
[[ -f "$TARGET/.claude/skills/$FORK_SKILL/SKILL.md" ]] && fork_skill=1
local_agents=$((core_agents + fork_agent))
local_skills=$((core_skills + fork_skill))

plugin_enabled=""
for f in "$TARGET/.claude/settings.json" "$TARGET/.claude/settings.local.json" \
         "$HOME/.claude/settings.json"; do
  [[ -f "$f" && -r "$f" ]] || continue
  v="$(jget "$f" '[k for k, on in d.get("enabledPlugins", {}).items() if on and k.startswith("plan-and-execute@")]')"
  if [[ -n "$v" && "$v" != "__ERR__" && "$v" != "[]" ]]; then
    plugin_enabled="$f"
  fi
done

if [[ $local_agents -eq 5 && $local_skills -eq 3 ]]; then
  pass "local install complete: 5 agents, 3 skills under .claude/"
elif [[ $core_agents -eq 4 && $core_skills -eq 2 && $((fork_agent + fork_skill)) -eq 0 ]]; then
  pass "local install complete: 4 agents, 2 skills under .claude/"
  info "/run-plan is not installed — this install predates it; install.sh --update adds the skill and its $ORCH_AGENT agent"
elif [[ $((local_agents + local_skills)) -gt 0 ]]; then
  fail "partial local install: $local_agents/5 agents, $local_skills/3 skills — re-run install.sh"
elif [[ -n "$plugin_enabled" ]]; then
  warn "no local install; running via the plugin — plugin agents drop permissionMode, so the read-only agents are only instructed not to write, and /run-plan's agent: line does not resolve to a plugin agent, so its orchestrator runs as general-purpose with Write"
else
  fail "not installed here: no .claude/ copies and no enabled plan-and-execute plugin"
fi

if [[ $local_agents -gt 0 && -n "$plugin_enabled" ]]; then
  fail "both distribution paths active: local .claude/ copies AND plugin enabled in $plugin_enabled — the orchestrator can pick the unenforced plugin copy; disable one"
elif [[ $local_agents -gt 0 ]]; then
  pass "single distribution path: plugin not enabled alongside the local copies"
fi

# ── 3. The local agent files themselves ──────────────────────────────────────

if [[ $local_agents -gt 0 ]]; then
  for a in $READONLY_AGENTS; do
    f="$TARGET/.claude/agents/$a.md"
    [[ -f "$f" ]] || continue
    if frontmatter "$f" | grep -Eq '^permissionMode:[[:space:]]*plan[[:space:]]*$'; then
      pass "$a keeps permissionMode: plan"
    else
      fail "$a has lost permissionMode: plan — read-only is now prompt-only"
    fi
  done

  for a in $WORKER_AGENTS; do
    f="$TARGET/.claude/agents/$a.md"
    [[ -f "$f" ]] || continue
    if grep -q '<!-- PROJECT:' "$f"; then
      warn "$a still carries its PROJECT marker — the test/check wrappers and danger zones were never adapted to this project"
    else
      pass "$a is adapted (PROJECT marker replaced)"
    fi
    # An allowlist without mcp__ entries hides every MCP server (and, without
    # ToolSearch, every deferred tool). Installs from before 0.2.1 carry one,
    # and --update keeps adapted worker files, so it survives upgrades.
    tools_line="$(frontmatter "$f" | grep -E '^tools:' || true)"
    if [[ -z "$tools_line" ]]; then
      pass "$a inherits the session's tools, MCP servers included"
    elif [[ "$tools_line" == *mcp__* ]]; then
      pass "$a allowlists MCP tools explicitly"
    else
      warn "$a has a tools: allowlist with no mcp__ entries — it cannot reach any MCP server; delete the tools: line"
    fi
    # The run log shows the user a report's first line and its flagged lines.
    # --update keeps adapted worker files, so an older report section survives
    # upgrades and the run log has nothing to pick out.
    if [[ "$a" == "implementer" ]]; then
      if grep -q 'Out of scope:' "$f"; then
        pass "$a marks what it left out of scope — the orchestrator and the run log can see it"
      else
        warn "$a has the report section from before 0.7.0 — no 'Out of scope:' line, no opening sentence for the run log; merge the Report section from this repo's agents/$a.md"
      fi
    fi
  done

  # The one restriction that stays on the orchestrator. An agent's own
  # disallowedTools does not reach the subagents it spawns; a skill's does.
  f="$TARGET/.claude/agents/$ORCH_AGENT.md"
  if [[ -f "$f" ]]; then
    withheld="$(frontmatter "$f" | sed -n 's/^disallowedTools:[[:space:]]*//p' | tr ',' ' ')"
    tools_line="$(frontmatter "$f" | grep -E '^tools:' || true)"
    if [[ " $withheld " != *" Write "* ]]; then
      fail "$ORCH_AGENT no longer withholds Write in disallowedTools — /run-plan's orchestrator can create files itself; re-run install.sh --update"
    elif [[ -n "$tools_line" && "$tools_line" != *Agent* ]]; then
      fail "$ORCH_AGENT has a tools: allowlist without Agent — /run-plan's orchestrator cannot delegate; delete the tools: line"
    else
      pass "$ORCH_AGENT withholds Write from the orchestrator alone — its workers keep it"
    fi
  fi

  for a in $ALL_AGENTS; do
    f="$TARGET/.claude/agents/$a.md"
    [[ -f "$f" ]] || continue
    if ! frontmatter "$f" | grep -Eq '^model:[[:space:]]*[^[:space:]]'; then
      fail "$a has no model: pin — it will inherit the session model"
    fi
    if frontmatter "$f" | grep -Eq '^background:[[:space:]]*true'; then
      fail "$a declares background: true — it stays in the background even with background tasks disabled, so the caller reviews an empty diff and the invoking skill's pin drops"
    fi
  done
fi

# Foreground delegation. Since 2.1.232 an interactive session backgrounds every
# subagent and nothing in an agent file can ask for the foreground; the
# documented switch is CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1, in settings env
# or the shell. A backgrounded completion starts a new turn at the session
# model/effort, which is where the skill's pin is lost.
bg_off=""
for f in "$TARGET/.claude/settings.json" "$TARGET/.claude/settings.local.json" \
         "$HOME/.claude/settings.json"; do
  [[ -f "$f" && -r "$f" ]] || continue
  v="$(jget "$f" 'd.get("env", {}).get("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS")')"
  [[ "$v" == "1" ]] && bg_off="$f"
done
if [[ "${CLAUDE_CODE_DISABLE_BACKGROUND_TASKS:-}" == "1" ]]; then
  pass "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 is set in this shell — delegations return in the foreground (shell-only; put it in settings env to make it standing)"
elif [[ -n "$bg_off" ]]; then
  pass "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 in $bg_off — delegations return in the foreground and the skill's model/effort pin holds"
elif [[ "${CLAUDE_CODE_FORK_SUBAGENT:-}" == "0" ]]; then
  warn "CLAUDE_CODE_FORK_SUBAGENT=0 — fork mode off, so Claude may foreground a delegation it needs; not a guarantee — set CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 instead (templates/settings.snippet.json)"
else
  fail "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS is not set — every delegation is backgrounded: /execute-plan's model/effort pin drops at the first completion notification, and a /run-plan orchestrator ends its run at its first delegation (templates/settings.snippet.json)"
fi
if [[ -n "${CLAUDE_CODE_EFFORT_LEVEL:-}" ]]; then
  warn "CLAUDE_CODE_EFFORT_LEVEL=$CLAUDE_CODE_EFFORT_LEVEL is set — it overrides /effort, settings and skill/agent frontmatter effort alike"
fi

if [[ $local_skills -gt 0 ]]; then
  skills_ok=1
  for s in $SKILLS; do
    f="$TARGET/.claude/skills/$s/SKILL.md"
    [[ -f "$f" ]] || continue
    if ! frontmatter "$f" | grep -Eq '^model:[[:space:]]*[^[:space:]]'; then
      fail "skill $s has no model: pin"
      skills_ok=0
    fi
    if ! frontmatter "$f" | grep -Eq '^disable-model-invocation:[[:space:]]*true'; then
      warn "skill $s lacks disable-model-invocation: true — its body loads even when not invoked"
      skills_ok=0
    fi
  done
  if [[ $skills_ok -eq 1 ]]; then
    pass "the $local_skills installed skills carry their model pin and stay unloaded until invoked"
  fi

  # A skill's disallowed-tools reaches every subagent spawned while the skill
  # is active, and a foreground run is one long turn. Installs before 0.3.2
  # withheld Write from the orchestrator this way — and so from every worker.
  # On a forked skill it is worse: the fork keeps the tool and the workers
  # lose it.
  for s in execute-plan "$FORK_SKILL"; do
    f="$TARGET/.claude/skills/$s/SKILL.md"
    [[ -f "$f" ]] || continue
    disallowed="$(frontmatter "$f" | sed -n 's/^disallowed-tools:[[:space:]]*//p' | sed 's/([^)]*)//g' | tr ',' ' ')"
    denied=""
    for t in $disallowed; do
      case "$t" in
        Write|Edit|NotebookEdit|Bash) denied="$denied $t" ;;
      esac
    done
    if [[ -n "$denied" ]]; then
      fail "skill $s disallows$denied — a skill's disallowed-tools reaches every worker it delegates to, so the implementers lose it too; re-run install.sh --update"
    else
      pass "skill $s withholds no tool its workers need"
    fi
  done

  # /run-plan is a fork onto the orchestrator agent, and its procedure is
  # execute-plan's file, read from the directory beside it.
  f="$TARGET/.claude/skills/$FORK_SKILL/SKILL.md"
  if [[ -f "$f" ]]; then
    fork_ok=1
    if ! frontmatter "$f" | grep -Eq '^context:[[:space:]]*fork[[:space:]]*$'; then
      fail "skill $FORK_SKILL lacks context: fork — it would run in the planning session's own context"
      fork_ok=0
    fi
    agent="$(frontmatter "$f" | sed -n 's/^agent:[[:space:]]*//p' | tr -d '[:space:]')"
    if [[ "$agent" != "$ORCH_AGENT" ]]; then
      fail "skill $FORK_SKILL names agent: ${agent:-<none>} — it must be $ORCH_AGENT, the agent file that withholds Write"
      fork_ok=0
    fi
    proc="$TARGET/.claude/skills/execute-plan/SKILL.md"
    if [[ ! -f "$proc" ]]; then
      fail "skill $FORK_SKILL is installed without execute-plan beside it — that file is its procedure"
      fork_ok=0
    elif ! grep -Eq '^## In this session[[:space:]]*$' "$proc"; then
      fail "skill execute-plan lacks the '## In this session' heading $FORK_SKILL tells its orchestrator to skip — the two are from different versions; re-run install.sh --update"
      fork_ok=0
    fi
    if [[ $fork_ok -eq 1 ]]; then
      pass "skill $FORK_SKILL forks onto $ORCH_AGENT and finds its procedure in execute-plan"
    fi

    # The run log: the mod in the skill's own folder that copies what the
    # orchestrator and its workers write into the chat while the run is going.
    # Claude Code loads it from there. Without it the terminal shows the
    # orchestrator's newest message and nothing older. It recognises a run by
    # the line the skill's text opens with, so the two must be from one version.
    mod_dir="$TARGET/.claude/skills/$FORK_SKILL"
    mod="$mod_dir/hooks/register.ts"
    if [[ ! -f "$mod" || ! -f "$mod_dir/hooks/hooks.json" || ! -f "$mod_dir/.claude-plugin/plugin.json" ]]; then
      warn "skill $FORK_SKILL has no run log beside it — while a run is going the chat gets nothing from it; install.sh --update adds .claude-plugin/ and hooks/ to the skill's folder"
    else
      marker="$(sed -n "s/^const MARKER = '\(.*\)'\$/\1/p" "$mod")"
      if [[ -z "$marker" ]] || ! grep -qF "$marker" "$f"; then
        fail "the run log beside $FORK_SKILL does not recognise this SKILL.md's run — the two are from different versions; re-run install.sh --update"
      elif [[ -n "$CC_VERSION" ]] && version_lt "$CC_VERSION" "2.1.335"; then
        warn "skill $FORK_SKILL has its run log beside it, but Claude Code $CC_VERSION is older than 2.1.335, where loading a mod from a skill's folder was measured — it may not load"
      else
        pass "skill $FORK_SKILL has its run log beside it — each handoff of a run is told in the chat as it happens"
      fi
    fi

    # The installed files are tracked by the project. Committed on a feature
    # branch they travel in that branch's pull request, where a reviewer reads
    # them as part of the feature.
    default_branch="$(git -C "$TARGET" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)"
    default_branch="${default_branch#origin/}"
    if [[ -z "$default_branch" ]] && git -C "$TARGET" show-ref --verify --quiet refs/heads/main 2>/dev/null; then
      default_branch="main"
    fi
    installed_at="$(git -C "$TARGET" log -1 --format=%H -- .claude/skills/"$FORK_SKILL" .claude/agents 2>/dev/null || true)"
    if [[ -n "$default_branch" && -n "$installed_at" ]] \
      && ! git -C "$TARGET" merge-base --is-ancestor "$installed_at" "$default_branch" 2>/dev/null; then
      warn "the installed skills and agents were last committed on a branch that is not in '$default_branch' (${installed_at:0:8}) — they will be in that branch's pull request; commit an install on '$default_branch', by itself"
    fi
  fi
fi

# ── 4. Settings this workflow recommends ─────────────────────────────────────

psettings="$TARGET/.claude/settings.json"
if [[ -f "$psettings" ]]; then
  v="$(jget "$psettings" 'd.get("plansDirectory")')"
  if [[ "$v" == "__ERR__" ]]; then
    warn "$psettings is not valid JSON"
  elif [[ -z "$v" ]]; then
    warn "plansDirectory not set — built-in plan mode writes to ~/.claude/plans/, outside version control (templates/settings.snippet.json)"
  elif [[ "$v" == /* || "$v" == *..* ]]; then
    fail "plansDirectory is '$v' — must be relative and inside the project root, or it is rejected"
  else
    pass "plansDirectory: $v"
  fi
else
  warn "no $psettings — plansDirectory not set (templates/settings.snippet.json)"
fi

# The routing line may sit in CLAUDE.md itself or in a file it imports: a
# CLAUDE.md that is only `@AGENTS.md` is a common layout, and Claude Code loads
# the import as if it were written there. One level of imports is followed.
routing_in=""
if [[ -f "$TARGET/CLAUDE.md" ]]; then
  if grep -Eq '/(execute|run)-plan' "$TARGET/CLAUDE.md"; then
    routing_in="CLAUDE.md"
  else
    while IFS= read -r import; do
      import="${import#@}"
      if [[ "$import" == \~/* ]]; then
        import="$HOME/${import:2}"
      elif [[ "$import" != /* ]]; then
        import="$TARGET/$import"
      fi
      if [[ -f "$import" ]] && grep -Eq '/(execute|run)-plan' "$import"; then
        routing_in="${import#"$TARGET"/}, which CLAUDE.md imports"
        break
      fi
    done < <(grep -oE '(^|[[:space:]])@[^[:space:]]+' "$TARGET/CLAUDE.md" | sed 's/^[[:space:]]*//')
  fi
fi
if [[ -n "$routing_in" ]]; then
  pass "the routing line for saved plans is in $routing_in"
else
  warn "CLAUDE.md does not mention /execute-plan, directly or through an @import — add the two-line snippet (templates/CLAUDE.md.snippet.md)"
fi

# Optional: the worker rows under the prompt. Without it a running worker shows
# its name and a token count and nothing of what it is doing. Claude Code runs
# the command the setting holds, so that is the path to check — not the place
# install.sh puts the script.
ssl_at=""
ssl_cmd=""
for f in "$TARGET/.claude/settings.json" "$TARGET/.claude/settings.local.json" \
         "$HOME/.claude/settings.json"; do
  [[ -f "$f" && -r "$f" ]] || continue
  v="$(jget "$f" '(d.get("subagentStatusLine") or {}).get("command")')"
  if [[ -n "$v" && "$v" != "__ERR__" && "$v" == *subagent-statusline.py* ]]; then
    ssl_at="$f"
    ssl_cmd="$v"
  fi
done
if [[ -z "$ssl_at" ]]; then
  info "subagentStatusLine not set — optional; with it each worker's row shows its current action, files changed and last check (templates/settings.snippet.json)"
else
  # The script's path as the command spells it, quotes dropped, with the two
  # things Claude Code would expand: the project directory and a leading ~.
  # A relative path is relative to the project, where the command runs.
  ssl_script="$(grep -oE "[^[:space:]\"']*subagent-statusline\.py" <<<"$ssl_cmd" | head -1)"
  ssl_script="${ssl_script//\$\{CLAUDE_PROJECT_DIR\}/$TARGET}"
  ssl_script="${ssl_script//\$CLAUDE_PROJECT_DIR/$TARGET}"
  if [[ "$ssl_script" == *'$'* ]]; then
    : # another variable: left as written, reported below
  elif [[ "$ssl_script" == \~/* ]]; then
    ssl_script="$HOME/${ssl_script:2}"
  elif [[ "$ssl_script" != /* ]]; then
    ssl_script="$TARGET/$ssl_script"
  fi
  if [[ "$ssl_script" == *'$'* ]]; then
    warn "subagentStatusLine in $ssl_at runs $ssl_script — a variable this check cannot resolve, so the script's presence is unverified"
  elif [[ -f "$ssl_script" ]]; then
    pass "subagentStatusLine in $ssl_at runs ${ssl_script#"$TARGET"/} — each worker's row shows what it is doing"
    if [[ -n "$CC_VERSION" ]] && ! version_lt "$CC_VERSION" "2.1.335"; then
      info "Claude Code $CC_VERSION says subagentStatusLine is deprecated in favor of mods and will stop working in a future release; it still drew the rows on 2.1.335"
    fi
  else
    warn "subagentStatusLine in $ssl_at runs $ssl_script, which does not exist — worker rows fall back to the default; re-run install.sh or fix the path"
  fi
fi

# ── 5. Test/check wrappers ────────────────────────────────────────────────────
# The worker agents are written against bin/test-<lang> and bin/check-<lang>.

shopt -s nullglob
wrappers=("$TARGET"/bin/test-* "$TARGET"/bin/check-*)
shopt -u nullglob

run_probe() { if command -v timeout >/dev/null; then timeout 10 "$@"; else "$@"; fi; }

if [[ ${#wrappers[@]} -eq 0 ]]; then
  warn "no bin/test-* or bin/check-* wrappers — the worker agents reference them; add wrappers or adapt the agent files (templates/bin/test-example.sh)"
else
  for w in "${wrappers[@]}"; do
    name="${w#"$TARGET"/}"
    if [[ ! -x "$w" ]]; then
      warn "$name is not executable"
      continue
    fi
    if [[ $PROBE -eq 1 ]]; then
      if run_probe "$w" </dev/null >/dev/null 2>&1; then
        fail "$name ran with NO target and exited 0 — nothing stops an agent from launching the full suite"
      elif run_probe "$w" "" </dev/null >/dev/null 2>&1; then
        fail "$name accepted an EMPTY-STRING target — an unset shell variable slips through the argument-count check"
      else
        pass "$name refuses a missing and an empty target"
      fi
    else
      pass "$name present and executable (static check only — --probe to verify it refuses an empty target)"
    fi
  done
fi

# ── 6. Plugin snapshot staleness ─────────────────────────────────────────────
# A directory-source plugin is copied into ~/.claude/plugins/cache/ at install
# time; editing the repo afterwards changes nothing that Claude Code loads.

INSTALLED="$HOME/.claude/plugins/installed_plugins.json"
if [[ -n "$plugin_enabled" && -f "$INSTALLED" ]]; then
  cache="$(jget "$INSTALLED" 'next((e[0].get("installPath") for k, e in d.get("plugins", {}).items() if k.startswith("plan-and-execute@") and e), None)')"
  if [[ -n "$cache" && "$cache" != "__ERR__" && -d "$cache" ]]; then
    stale=0
    for rel in skills/make-plan/SKILL.md skills/execute-plan/SKILL.md \
               skills/run-plan/SKILL.md agents/planning-researcher.md \
               agents/plan-reviewer.md agents/plan-orchestrator.md; do
      if [[ -f "$cache/$rel" ]] && ! diff -q "$SRC/$rel" "$cache/$rel" >/dev/null 2>&1; then
        stale=1
      fi
    done
    if [[ $stale -eq 1 ]]; then
      warn "plugin cache at $cache differs from this repo — the installed plugin is a stale snapshot; reinstall it"
    else
      pass "plugin cache matches this repo"
    fi
  fi
fi

# ── 7. Version, informational ────────────────────────────────────────────────
# The newest version this repo records a measurement on: the highest version
# number its README sets in bold.

if [[ -n "$CC_VERSION" ]]; then
  tested="$(grep -oE '\*\*[0-9]+\.[0-9]+\.[0-9]+\*\*' "$SRC/README.md" 2>/dev/null \
            | tr -d '*' | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)"
  if [[ -n "$tested" ]] && version_lt "$tested" "$CC_VERSION"; then
    info "Claude Code $CC_VERSION installed; this repo's newest measurements are on $tested — behaviour can drift between versions"
  else
    info "Claude Code $CC_VERSION"
  fi
fi

echo
echo "$npass pass, $nwarn warn, $nfail fail"
[[ $nfail -eq 0 ]]
