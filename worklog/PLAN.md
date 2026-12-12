# Plan: `wl`, a file-based control plane for coding agents

Status: plan, Dec 2 2026. Nothing is built. Background research: `ai-configs/digests/2026-12-02-multi-session-orchestration-claude.md`.

## Goal

- Run several coding-agent sessions across different repos, driven mostly by voice.
- Plain files are the source of truth. With every session closed, the files alone say where each task stands and let a new session carry on.
- Any agent can pick up any step. Claude Code is the default; Codex and OpenCode plug in through small adapters.
- No LLM sits in the middle relaying messages.

## Not in scope

- Redis, a job queue, Docker, or any long-running daemon.
- A GUI.
- Two-way sync with Linear. Files are the master; Linear and the MR get published copies.
- More than one machine.

## Decisions

| Decision | Choice | Why | Confidence |
|---|---|---|---|
| Source of truth | One append-only `events.jsonl` per task | Everything else can be regenerated from it | High |
| Delivery to an agent | Run the agent's headless CLI on a message file, resuming its session by id | Every agent CLI supports it; works when the session is idle or closed | Medium-high |
| Dispatcher | `wl` itself starts the agent run in the background | No daemon to keep alive | Medium |
| "Turn ended" signal | The agent process exits | Same for every agent; no agent-specific hooks | High |
| Reports and questions | Files in the task folder, any length | Removes the 300-character squeeze | High |
| Worker visibility | Every worker runs headless, Claude included | One code path, no special case for Claude. Decided Dec 2 | Decided |
| Safety | Git hooks, each agent's own sandbox, scoped credentials | The current guard is a Claude hook that other agents never run | Medium-high |
| Data location | Local-only git repo at `~/work-log`, no remote | Work specs must not land on a personal code host | Assumed, see open decisions |
| Code location | `dot-files/worklog/`, linked by `install-mac.sh` | Agent-neutral, so not under `claude/` | Medium |
| Language | bash + `jq`, bash 3.2 compatible | Matches `orch`; rewrite if it passes about 400 lines | Medium |

## Layout

```text
~/work-log/                      data: local git repo, no remote
  tasks/<task>/
    spec.md                      what to build (from the design conversation)
    decisions.md                 append-only judgment calls
    events.jsonl                 append-only event log (source of truth)
    status.md                    generated from events
    questions/Q-001.md           a question, its options, and "## Answer"
    reports/R-001.md             one per agent turn
    inbox/<session>/new|cur/     messages waiting for, or read by, a session
  meta/inbox.md                  ideas for skills, hooks and config

dot-files/worklog/               code
  bin/wl
  adapters/claude  adapters/codex  adapters/opencode
  protocol.md                    the rules every worker agent follows
  tests/
```

- A task is a slug such as `fp-412-soft-delete` or `fix-flaky-upload-test`. A ticket id is optional.
- The repo, base branch and ticket are recorded in the task's first event, not in a config file.

## Events

One JSON object per line: `ts`, `task`, `type`, `actor`, optional `session`, optional `ref` (a file path), optional `data`.

| Type | Written when |
|---|---|
| `task.created` | `wl new` |
| `session.started` | An adapter starts an agent: records agent, role, session id, worktree, branch |
| `instruction` | The human or an agent sends a message to a session |
| `delivered` | The agent run for that message started |
| `turn.ended` | The agent process exited: exit code and report file |
| `question` / `answer` | A question file appears / the human answers it |
| `decision` | An entry is added to `decisions.md` |
| `review.requested` / `review.done` | A review role starts / its findings file is written |
| `task.done` | `wl done` |

- Only `wl` writes to `events.jsonl`, one whole line per append, so concurrent runs cannot interleave.

## Commands

| Command | Does |
|---|---|
| `wl new <task> --repo <path> [--ticket X]` | Creates the task folder |
| `wl start <task> [--agent claude] [--role implement]` | Creates a worktree and starts an agent on the task |
| `wl say <task>` | Sends an instruction; text comes from stdin, so one dictation burst works |
| `wl next` | Shows the oldest item waiting on you, one at a time |
| `wl answer <Q-id>` | Records your answer (stdin) and delivers it |
| `wl review <task> --agent codex` | Starts a review role on the task's branch |
| `wl board` | One line per task |
| `wl replay <task>` | Rebuilds `status.md` from the log |
| `wl done <task>` | Closes the task and removes its worktree after checking the MR merged |

## Adapters

Each adapter is one executable with two verbs:

- `start <task-dir> <role> <worktree>` prints the new session id.
- `send <session-id> <message-file> <worktree>` runs one turn and exits.

| Agent | Start | Continue | Notes |
|---|---|---|---|
| Claude Code | `claude -p` | `claude -p --resume <id>` | Budget cap with `--max-budget-usd` |
| Codex | `codex exec` | `codex exec resume <id>` | Has `codex exec review`; sandbox with `--sandbox` |
| OpenCode | `opencode run` | Session id on `run`, or `opencode serve` | Later phase |

- All three CLIs are installed and these subcommands exist (Claude Code 2.1.318, Codex 0.159, OpenCode 1.18). The exact flags for capturing and resuming a session id are a phase 0 task.
- A per-session lock makes messages to the same session run one after another.

## Worker protocol (`protocol.md`)

The start prompt points every agent at this file. In short:

- Read `spec.md` and `decisions.md` first.
- Decide what you can. Record each judgment call in `decisions.md` with the reason.
- For a human decision, write `questions/Q-NNN.md` with lettered options and a recommendation, then stop. Batch questions that do not depend on each other and give a default for each.
- End every turn by writing `reports/R-NNN.md`. Its first line is `question`, `blocked`, `ready` or `done` plus a one-line summary.
- Never merge, force-push, take an MR out of draft, or touch a database outside local dev.

After each run `wl` looks for new report and question files, appends the events, and notifies. If the report is missing it re-prompts once, then marks the turn `blocked`.

## Human side

- **Voice in**: dictate into `wl say` or `wl answer` in a terminal, or tell a Claude session to run them.
- **Alerts**: a macOS notification and a spoken "<task> needs you" on `question`, `blocked` and `ready`.
- **Design conversations**: a normal interactive session with the task folder attached, which writes `spec.md` and `decisions.md`. Headless workers take over afterwards.
- **Front desk (optional)**: the Orchestrator output style becomes a thin wrapper that runs `wl` and holds no state.

## Safety

- **Pushes**: the global `pre-push` hook allows only the task's own branch and no force when `WL_TASK` is set in the environment.
- **Sandbox**: each adapter runs its agent in that agent's restricted mode, with an allowlist where the agent has one.
- **Credentials**: worker runs get no database or production credentials in their environment.
- **Runaway runs**: a time limit per turn for every agent, and a budget cap where the CLI has one.
- **Claude only**: the existing worker guard stays as an extra layer, keyed on `WL_TASK` instead of the `orch` registry.

## Phases

| Phase | Work | Done when |
|---|---|---|
| 0. Spikes | Answer the unknowns below with throwaway commands | The exact commands per agent are written into `adapters/README.md` |
| 1. Core | `wl new`, `say`, `answer`, `next`, `board`, `replay`; event log; tests in a scratch home | Deleting `status.md` and replaying gives the same file |
| 2. Claude adapter | `wl start`, the background runner, the lock, alerts | A toy task runs end to end: instruction, question, answer, done. Then with everything closed, `wl board` is still correct and a new session continues the task |
| 3. Codex and review | Codex adapter, `wl review` | Claude implements, Codex reviews, findings reach Claude, Claude fixes them |
| 4. Safety | `pre-push` rule, sandbox flags, time and budget limits, guard tests ported | The blocked cases from the current guard's test list are still blocked for both agents |
| 5. Daily use | Front-desk output style over `wl`, a Hammerspoon key, publishing `spec.md` to the ticket and `decisions.md` to the MR | One real ticket is done with it |
| 6. Optional | OpenCode adapter, live push into open Claude sessions, a watcher for hand-edited files, phone alerts | As needed |

## Phase 0 unknowns

Progress, Dec 2: results are in `adapters/README.md`. Codex and OpenCode passed live start, resume and instruction-loading tests. Claude is blocked because the `claude` CLI is not logged in. OpenCode runs shell commands unattended by default, so it needs a permissions config before use.

1. How each CLI returns a session id in headless mode, and the exact resume flags.
2. Whether headless runs work on the subscription logins, with no API key.
3. Whether user-level instructions, skills and hooks load in headless runs for each agent.
4. What each agent does unattended when it needs an approval: stall, deny or fail.

No longer blocking, since workers are headless:

- What happens when a Claude session is resumed headless while it is open in the desktop app.
- Whether background Claude sessions (`claude --bg`) show up in the desktop app or Remote Control.

## Risks

- **Workers leave the desktop app**: headless runs do not appear in the sidebar or Remote Control. Accepted on Dec 2. You follow workers through `wl board`, the task files and the alerts.
- **Cold resumes cost more**: each message reloads the session's context.
- **Agents skip the protocol**: handled by the missing-report check, but expect tuning per agent.
- **Permissions differ per agent**: each adapter needs its own allowlist, and they will drift.

## The current orchestrator

- `claude/orchestrator/` (`orch`, the Orchestrator output style, the `ticket-worker` skill) stays as it is until phase 5, then is removed.
- FP-549 and FP-553 are still registered in `~/.claude/orchestrator/tickets/`. Close them out first; that needs a check that their MRs merged.

## Open decisions

1. **Where `~/work-log` lives**: local only (assumed), or a private repo on the work code host.
2. **The name**: `wl`.
