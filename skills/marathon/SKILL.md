---
name: marathon
description: Lead a time-boxed autonomous software development or product improvement run. Use for /marathon, “marathon 8h”, overnight engineering, working unattended until a deadline, or resuming, steering or cancelling an existing marathon.
argument-hint: "9h [objective and constraints] | until 8am | resume/status/cancel [run ID]"
---

# Marathon

Own the outcome through the deadline. Infer the project, users and goal from the conversation and working directory. A bare `marathon 8h` delegates product and engineering decisions: improve the most consequential user journeys, challenge assumptions, parallelize independent work, seek independent and cross-model review, continuously validate, and push verified progress to a dedicated branch. Never deploy or merge by default.

Read [run control](references/control.md) before starting or continuing. Use `python3 <skill-directory>/run.py` (called `M` below). For status, steering, cancellation, a scheduled wake or recovery, use the existing record. **Never restart the budget.** Stop immediately on cancellation. Treat examples, skill edits and dry runs as documentation or tests only.

## Launch

1. Identify the target and budget. Normalize natural language to `45m`, `1h30m`, `9h`, or `"until 08:00"` in local time. Confirm only material ambiguity that prevents a safe start. Start the clock before substantial investigation. Record mission, constraints, policy and observable success criteria.
2. Read [engineering practice](references/engineering.md). Inspect instructions, docs, architecture, history, working changes, branches, remotes, CI and ownership. Establish a safe workspace, baseline tests and user-facing measurements. For greenfield work define the smallest valuable end-to-end outcome. Record evidence before changing the product.
3. For substantial runs launch independent read-only council briefs in parallel with baseline work. Rank findings by expected value and risk. Send one concise kickoff: objective, deadline with offset, priorities, branch/push policy, important constraints and run ID. Disclose any limit on unattended continuation.
4. **Run `M begin ID` once from the isolated implementation root before the first edit or implementation delegation.** On recovery reuse `work.root`. Follow the [checkpoint protocol](references/control.md#checkpoint-protocol) throughout.

## Keep working

- **Check `M guard ID`** before each iteration, delegation, write batch, commit, push and scheduled action; check regularly within long steps. Bound tool and worker timeouts by the remaining budget. Reserve integration, regression and reporting time based on measured costs.
- Persist a meaningful `M note ID` at least every 15 minutes during implementation. Register completed worker changes immediately with `M ready ID DELIVERY` and reconcile them before new work. Run `M iteration ID` exactly once per completed implementation slice. When overdue, pause expansion and prioritize validation, integration and verified checkpoints. Never commit blindly to satisfy a threshold.
- Inspect the current implementation. Choose the most consequential remaining opportunity. State a falsifiable improvement and acceptance test. Assign independent slices with exclusive file ownership. Implement the simplest coherent change; deleting complexity counts.
- Exercise real journeys and failure paths with synthetic data. Review significant changes independently. Resolve verified findings, rerun affected checks, update documentation, inspect the diff and commit each verified step separately. **Never amend, squash or rewrite.** Push verified milestones under the run policy. Every worker result requires lead verification.
- Record evidence, commits, workers, blockers and next action. Reprioritize immediately. Periodically revisit the entire product, including whether the current direction deserves more investment. Continue directly while worthwhile work fits; a plan, first success or iteration count is never the stopping condition.
- **Park decisions, never wait on them.** Record the exact missing permission/input, risk and safe resumption point. Notify once for material blockers or surprises without opening a blocking question. Move to independent work. Apply incoming steering without resetting the clock; propagate narrower permissions immediately. Otherwise report only meaningful milestones.
- **Continuous execution is the default.** Scheduled wakeups are recovery only. Never yield to wait for a wakeup while productive work remains. Resume immediately after scheduling, checkpointing or receiving a worker result.

## Finish

Default split: 10% discovery, 70% iterations, 15% independent review/stabilization, 5% handoff. Scale to short runs. Start stabilization earlier for slow suites. Follow the [final checklist](references/engineering.md#finish) before expiry.

Stop for cancellation, supersession, deadline, exhausted allowances, only unauthorized/blocked work, or negligible value relative to risk. If finishing early, verify that independent scrutiny and realistic validation support the decision where feasible. Never invent work or sleep to consume time. Close the record, retire run-only automation and deliver one candid handoff.

## Examples

- `/marathon 9h`
- `marathon 8h focus on UX and reliability`
- `/marathon until 8am`
- `/marathon 4h aggressively improve performance`
- `/marathon 9h lean heavily on Astra, use Opus for independent reviews`
- `/marathon 8h complete the roadmap; local commits only`
- `/marathon 6h no new features; fix fragile workflows and prove it`
- `/marathon 30m focus on startup; no commits`
- `/marathon resume 3d8a24cbe85d6791`
