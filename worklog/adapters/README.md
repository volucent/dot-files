# Adapter commands: phase 0 notes

Status, Dec 2 2026:

- **Codex and OpenCode**: start, resume, instruction loading and an unattended write attempt were run live with tiny prompts in an empty scratch repo. Results are below.
- **Claude Code**: flags are read from `--help`. No live run has succeeded, because the CLI is not logged in.

## Rules for every adapter

- **Close stdin.** `codex exec` run from a script with an open, empty stdin printed "Reading additional input from stdin..." and hung until killed. Run every agent with `< /dev/null`, or pipe the prompt in on purpose.
- **Put a time limit on every run.** None of the three has a built-in wall-clock limit flag in its help.
- **Do not trust exit codes alone.** All runs below exited 0, including the one where the requested command failed.

## Claude Code 2.1.318 (not yet run live)

| Step | Command |
|---|---|
| Start | `claude -p "<prompt>" --session-id <uuid> --output-format json` |
| Continue | `claude -p --resume <uuid> "<prompt>" --output-format json` |

- **Blocker**: `claude auth status` reports `loggedIn: false`, both in a desktop-app session's shell and with a clean environment. Four test runs returned `Failed to authenticate`. The desktop app's login does not carry over to `claude -p` run from a shell.
- **Fix**: the CLI's own message suggests `claude auth login`, or `claude setup-token` with `CLAUDE_CODE_OAUTH_TOKEN` for unattended jobs.
- **Caveat**: the status check ran in a sandboxed shell, which may hide a keychain login. Run `claude auth status` in a normal terminal to be sure.
- **Session id**: `--session-id` takes a UUID chosen by the caller, so `wl` can log the id before the run starts.
- **Working directory**: the process's cwd. Use `--add-dir` to give it the task folder in `~/work-log`.
- **Unattended approvals**: `--permission-prompts none` means nobody answers a prompt. `--permission-mode` takes `acceptEdits`, `auto`, `bypassPermissions`, `manual`, `dontAsk` or `plan`. `--allowedTools` sets an allowlist.
- **Limits**: `--max-budget-usd <amount>`.
- **Do not use `--bare`**: it skips hooks, which would drop the worker guard.
- **Output**: one JSON object with `session_id`, `is_error`, `subtype`, `num_turns`, `total_cost_usd` and `result`.
- **Error check**: a failed login came back as `is_error: true` with `subtype: "success"`. Test `is_error`, not `subtype`.
- **To confirm**: whether user-level instructions and hooks load, and what a denied approval looks like in the output.

## Codex 0.159 (run live)

| Step | Command |
|---|---|
| Start | `codex exec --json -s workspace-write -C <worktree> "<prompt>" < /dev/null` |
| Continue | `codex exec resume <thread-id> "<prompt>" --json < /dev/null` |
| Review | `codex exec review --base <branch>` (also `--uncommitted`, `--commit <sha>`) |

- **Login**: works headless on the ChatGPT login, with no API key.
- **Session id**: the first JSON line is `{"type":"thread.started","thread_id":"<uuid>"}`. A resumed run prints the same id again.
- **Resume**: confirmed. The resumed run remembered its earlier reply.
- **Instructions**: confirmed. An `AGENTS.md` in the repo root was loaded.
- **Sandbox survives resume**: a session started with `-s read-only` and then resumed could not create a file ("Operation not permitted"), although `resume` has no `-s` flag. The run ended normally with exit 0 and did not stall.
- **Output**: JSON lines of type `thread.started`, `turn.started`, `item.completed` (with `item.type: "agent_message"` and `text`) and `turn.completed`.
- **Report to a file**: `-o, --output-last-message <FILE>` writes the final message, which suits `reports/R-NNN.md`. Not yet tried.
- **Extra folder**: `--add-dir <DIR>` for the task folder. Not yet tried.
- **Noise on stderr**: every run logged a failed OAuth refresh for a `stripe` MCP server in the Codex config. Harmless to the run, but the adapter should not treat stderr output as failure.

## OpenCode 1.18 (run live)

| Step | Command |
|---|---|
| Start | `opencode run --format json --dir <worktree> --title <task> "<prompt>" < /dev/null` |
| Continue | `opencode run -s <session-id> --format json --dir <worktree> "<prompt>" < /dev/null` |

- **Login**: works headless on the stored OpenAI OAuth credential.
- **Session id**: every JSON event carries `sessionID`, in the form `ses_...`.
- **Resume**: confirmed with `-s`.
- **Instructions**: confirmed. An `AGENTS.md` in the repo root was loaded.
- **No approval gate by default**: asked to run `touch`, it ran the shell command and created the file, with nobody approving and without `--auto`. OpenCode must get an explicit permissions config before it is used as a worker.
- **Output**: JSON events of type `step_start`, `text`, `tool_use` and `step_finish`.
- **Server mode**: `--attach <url>` sends the run to a running `opencode serve`. Not tried.

## Phase 0 scorecard

| Unknown | Claude Code | Codex | OpenCode |
|---|---|---|---|
| Session id capture and resume | Flags known, not run | Confirmed | Confirmed |
| Headless on a subscription login | Blocked: CLI not logged in | Confirmed | Confirmed |
| Repo `AGENTS.md` loads headless | Not run | Confirmed | Confirmed |
| Unattended write with nobody to approve | Not run | Denied by the sandbox, no stall | Allowed by default |

Still to check for all three: user-level instructions and skills, hooks, and passing the task folder as an extra directory.
