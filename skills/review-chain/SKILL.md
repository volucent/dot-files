---
name: review-chain
description: Review an MR in a chain — an Opus pass finds everything, fresh Fable passes weed out the negligible and the wrong, then a quiz settles which survivors block the merge.
argument-hint: "[MR iid | MR URL | branch]  (default: the current branch's MR)"
disable-model-invocation: true
allowed-tools: Bash, Read, Write, Glob, Grep, Agent, Skill, AskUserQuestion, mcp__linear-server__get_issue
---

Arguments: `$ARGUMENTS`

Each pass's prompt carries only what its step lists, nothing from this
conversation.

Work in `$S = <scratchpad>/review-chain-<iid>/`. Passes read and write files
there, so findings stay out of this context until step 4.

## 1. Pin the MR

- Resolve the argument with `glab mr view <iid|branch> -F json` (a URL → its
  iid; no argument → the current branch). Take `iid`, `title`, `description`,
  `web_url` and `diff_refs` (`base_sha`, `start_sha`, `head_sha`). No MR → say
  so and stop.
- `git fetch origin refs/merge-requests/<iid>/head`. An empty
  `git diff --stat <base_sha> <head_sha>` → say so in one line and stop.
- When `HEAD` is `head_sha` and the tree is clean, the code dir is the current
  checkout; otherwise `git worktree add --detach $S/code <head_sha>` and the
  code dir is `$S/code`.
- Write `$S/intent.md`: MR title and description, the Linear ticket the
  description names (title, description, acceptance criteria), and the MR's
  discussion threads, resolved or not (`glab mr view <iid> --comments`).

## 2. Pass 1 — Opus finds

One `Agent` (`subagent_type: general-purpose`, `model: "opus"`), foreground.
The prompt carries the code dir, `git diff <base_sha> <head_sha>` (the command,
not the diff), the path to `intent.md`, and this brief:

- Standards: the docs `AGENTS.md` points at for the areas the diff touches.
- For every hunk, read the surrounding code, the callers of each changed
  symbol and the tests touching it. Look especially for broken invariants,
  data/migration shape, tests that pass for the wrong reason, and gaps against
  the ticket.
- Recall over precision: later passes weed.
- Write the findings to `$S/pass-1.md` as a numbered list, each item:
  `severity (Critical / Should fix / Nit) — file:line — claim — failure
  scenario (concrete inputs/state → wrong outcome)`. A finding with no
  failure scenario is a Nit. Reply with only the count per severity.

## 3. Passes 2–3 — Fable weeds

Each pass is one `Agent` (`subagent_type: general-purpose`, `model: "fable"`),
foreground. Pass N reads `$S/pass-(N-1).md` and writes `$S/pass-N.md`. The
prompt carries pass 1's three inputs, the input and output paths, the **bar**
below, and this brief:

- Judge every finding in the input's kept list (ignore any `## Dropped`) by
  opening the cited code. Weed only: add no findings. Keep each finding's
  pass-1 number.
- Each finding gets one verdict:
  - `keep` — tighten the wording, re-grade the severity if it was wrong, and
    keep the failure scenario.
  - `drop: wrong` — the scenario cannot happen; cite the `file:line` (guard,
    type, caller, test) that prevents it. Without a citation it is not wrong.
  - `drop: negligible` — real, but below the bar: nobody would hold the merge
    for it or come back to fix it.
  - `drop: duplicate of #N`.
  - `drop: already raised` — an MR thread or a "Review decisions" section in
    `intent.md` covers it.
- Write `pass-N.md` as the kept list in the pass-1 format, then a
  `## Dropped` section, one line each: `#N <claim> — <verdict> — <reason>`.
  Reply with only kept and dropped counts.

The **bar**: every line of the memory index in your context that sets what is
or isn't worth flagging, pasted into the prompt; omit it when there are none.

Run pass 3 only when pass 2 keeps any Nit, or more than five findings.

## 4. Show the survivors

Read the final pass file and every `## Dropped` section. Print:

1. **Survivors**, ranked by severity, in the pass-1 format.
2. **Dropped**, one line each with the pass that dropped it and why.

Nothing survived → say so in one line and go to step 6.

## 5. Quiz: blocking or not

Invoke the `quiz` skill with the survivors as its topic. Every survivor gets a
question, with these options:

- **Blocking** — the author must change it before merge.
- **Non-blocking** — a comment the author may take or leave.
- **Drop** — not worth raising.

## 6. Close out

- Quiz's offer to record the decisions on the MR takes this form: Blocking and
  Non-blocking ones as inline diff threads
  (`glab api projects/:id/merge_requests/<iid>/discussions`, `position` from
  `diff_refs` + `file:line`), non-blocking prefixed `Non-blocking:`; a
  `file:line` outside the diff goes in a general note (`glab mr note <iid>`).
  Show the terse drafts and wait for a yes.
- Every stop after step 1 ends here: remove the worktree if you added one
  (`git worktree remove $S/code`).
