# Run control

Requires Python 3 on macOS/Linux. Use the installed skill's absolute path even after changing worktrees. In shell examples define the function again in each fresh shell:

```bash
M() { python3 "$HOME/.agents/skills/marathon/run.py" "$@"; }
M start 'until 8am' --mission 'Improve first run for new users' \
  --constraints 'No live data; no deployment; preserve existing formats' \
  --success 'Fresh install completes offline; existing workspaces still open' --policy push
```

Use `--policy local` for local-only or `no-commit` for no commits. `push` is the default subject to the Git safeguards. Record any additional restrictions, focus and model preferences. The helper reads `OPENCODE_SESSION_ID`; elsewhere supply `--owner SESSION_ID` **before** the subcommand using a stable, unique session identifier. Never impersonate another owner.

For example, `marathon 8h` starts with `M start 8h --mission 'Improve the highest-impact workflows for this project' --constraints 'Dedicated branch only; no deployment or merge; synthetic data' --success 'Reproduce and improve observed user problems; relevant regressions pass'`. Refine the criteria with project-specific evidence in `record.baseline`. Use the returned `id` as `$id` and the recorded base and branch for isolation. `M` is a shell function, not an installed binary.

- Start once at the intended project root. The helper records the Git common directory, original root, committed base, branch, remote names and dirty paths. No Git writes. Review actual diffs separately. For an unborn branch or non-repo, record existing files and preservation strategy before editing. A nested project inside an unrelated repo needs explicit boundaries.
- Durations measure elapsed seconds. `until` means the next occurrence on the system clock. Check the printed date and offset against intent, especially around midnight and DST. Normalize an explicit zone first. If the specified date has passed, stop. The immutable end epoch controls every continuation.
- Private JSON lives in `${XDG_STATE_HOME:-~/.local/state}/marathon/ID.json`. Keep that location outside the project. Use the same state directory for all workers and continuations. Atomic replacement and an exclusive lock protect cooperating local callers. No secrets, private payloads, embedded remote credentials or raw logs. Keep the returned path for recovery.

```bash
M status "$id"
M guard "$id" || exit 1
M note "$id" <<'JSON'
{
  "workspace":"absolute worktree path; branch; safe remote name or local-only reason",
  "baseline":"base SHA; original work excluded; suite outcome and timing; metric",
  "progress":"completed slices and decisions; link to local evidence",
  "commits":"SHA: outcome; last verified remote SHA",
  "priorities":"ranked remaining opportunities and acceptance criteria",
  "blockers":"parked decisions; risk; exact input needed; resume point",
  "workers":"session IDs, responsibilities, owned paths, deadlines and status",
  "validation":"local/simulated/integration/live results and gaps",
  "steering":"timestamped priority or permission changes",
  "next":"one concrete next action"
}
JSON
```

`note` reads JSON on stdin and replaces only supplied record fields. Preserve prior material evidence within each updated field. Update at milestones, delegation, new steering, before compaction and before yielding. Only the lead writes the record or schedules work. For longer transfers use `handoff` to produce a redacted temporary companion pointing here.

## Recovery and exclusivity

1. For an omitted ID, inspect local records for the current root/common Git directory or recorded workspace. Resolve ambiguity before acting. Never create a second run as a recovery strategy.
2. `status ID` works even after stop. Read the original constraints, policy, steering, deadline, blockers, workers and next action. Reconcile status against Git, diffs, tests, branch, outstanding jobs and actual worker state. Avoid repeating a successful push, commit or experiment. A stored plan alone proves nothing.
3. Same session: serialize continuations on the original lead's queue. A wake during active work is a checkpoint in that loop. Never run two leads. New session: only after verifying the old lead has stopped and takeover is authorized, run `M takeover ID PREVIOUS_OWNER`. This compares the recorded owner under lock. Reconcile any old wake immediately. The old lead must stop on a failed guard. If exclusivity cannot be established, inspect only.
4. `guard ID` returns phase and seconds remaining. On failure stop work, inspect status and reconcile. Workers use `status ID` and verify active status, original owner, scope and deadline before each batch. Cap long commands, check at least every few minutes, and leave time to stop them. These checks are cooperative; they cannot interrupt an already running external command or restart a dead host.

## One-shot continuity

Use native continuation first. If interruptions are likely or the harness requires wakeups, discover the available scheduler. In OpenCode use `automation.list/create/delete` through Code Mode. Use only same-session serialized **one-shot** prompts. Never use recurring cron, new autonomous sessions, busy polling, sleep loops or a persistent daemon. If unavailable, say what can continue and give the resume ID. Keep working while the session runs.

1. Check the clock and list existing jobs. Reconcile by exact name, session and stored job ID. Reserve one recovery checkpoint with `M reserve ID SECONDS_FROM_NOW` (e.g. 1200, shortened before stabilization). Allow for latency and the final report. The helper rejects duplicates and wakes at or past expiry. Keep doing useful work.
2. Use the returned `wake.ticket` and offset-bearing `wake.when`. Create exactly one `trigger: {type:"at", at: WHEN}` named `marathon:ID:TICKET`, `action: {type:"prompt", to:{session:OWNER}, prompt: ...}`. Use this prompt with values substituted:

   > Load marathon in continuation mode. Run ID, record PATH, owner OWNER, deadline END, scope SUMMARY, constraints POLICY. Read status first; stop on cancellation, expiry, changed owner or stale ticket. Consume TICKET once. Recover the original mission and latest constraints from the record. Continue the same lead loop only. Never start a fresh run.

3. Immediately `M bind ID TICKET JOB_ID`. Confirm exact trigger and target. If creation or binding is ambiguous, list and reconcile before retry. A crash between reservation and binding leaves a reservation: adopt the matching job, or clear only after confirming absence. Delete any late, duplicate or mismatched run-owned job. Never touch unrelated jobs.
4. On delivery `M consume ID TICKET` before resuming. This rejects early, replayed or expired deliveries. Re-arm only if needed. If a wake was missed, check the scheduler first and use `M clear ID TICKET` after confirming deletion/absence. Guard again before work. Use a scheduler only when its prompts can be serialized and expire safely.

## Stop

- On user cancellation immediately `M cancel ID`, stop delegated work and owned commands, and skip all further product changes, commits and pushes. Superseding the mission closes the old run. For ordinary completion `M finish ID 'reason'` before expiry. An expired record is already closed to work.
- On every exit inspect `status`, delete outstanding run-specific automations, confirm absence and `M clear ID TICKET` for any outstanding reservation. Cleanup and reporting only after stop. Never remove an unverified worktree or discard unfinished changes. Report any cleanup left over. A hard interruption can prevent cleanup; reconcile on recovery.
