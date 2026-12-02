---
name: review-sub
description: Review the current branch against master in two stages — fresh finder sub-agents hunt for problems, then independent verifier sub-agents try to prove or disprove each finding with evidence — then walk the user through what survived. `verify` mode runs only stage 2 on findings already in the conversation (use it instead of "review again").
argument-hint: "[verify] [model: fable|opus|sonnet|haiku] [--no-prompt]"
disable-model-invocation: true
allowed-tools: Bash, Read, Glob, Grep, Edit, Write, Agent, AskUserQuestion
---

# review-sub

Arguments: `$ARGUMENTS`

Why two stages: finding and judging are different jobs with opposite biases.
A finder asked to "review" is pushed to produce findings, so it over-reports.
A second reviewer asked to look at those findings is pushed to doubt them, so
it over-dismisses (LLMs flip correct answers about half the time when merely
challenged). Neither opinion is ground truth. Evidence is: a code path, a
guard, a caller, a test run. So stage 2 decides by evidence, in both
directions, and never by a second opinion.

## Step 1: Parse arguments

- **Mode** — `verify` as a word in the arguments → **verify-only**: skip
  steps 2–3, take the findings already in this conversation (from an earlier
  review, a pasted MR comment, another tool) and go to step 4.
- **Model** — first word matching `fable`, `opus`, `sonnet`, or `haiku`
  (phrases like "a fable sub agent" count). None given → `opus`. Finders use
  this model. Verifiers use the **other** strong model (opus ↔ fable; sonnet
  or haiku → opus), so stage 2 doesn't share stage 1's blind spots.
- **Prompting** — default is **prompt** (step 6a). `--no-prompt` (or "no
  prompt", "don't ask one by one") → **no-prompt** (step 6b).

## Step 2: Collect the diff

Always review against `master`.

```bash
base=$(git merge-base master HEAD)
git diff --stat "$base"
```

`git diff "$base"` covers committed and uncommitted work. If it's empty, say
so in one line and stop.

## Step 3: Stage 1 — finders

Launch **two** `Agent`s in one message (`subagent_type: general-purpose`,
`model` from step 1), and wait for both. They get no context from this
conversation and must not be told what you think is wrong. Each prompt
carries:

- Repo path, the merge-base SHA, and the command `git diff <sha>` (don't paste
  the diff).
- Instruction to read and follow `~/.claude/skills/review.md` first.
- Its angle. Same diff, different lens, so the two don't sample the same
  bugs:
  - **A — behaviour:** wrong results, missed edge cases (empty, null, zero,
    duplicates, concurrency, retries, time zones), error handling, security.
  - **B — integration:** callers and callees of every changed symbol, broken
    invariants, data/migration shape, tests that now pass for the wrong
    reason, mismatch with the commit messages' stated intent.
- Required output, a numbered list. Each item:
  `severity (Critical / Should fix / Nit) — file:line — claim — failure
  scenario (concrete inputs/state → wrong outcome) — confidence 0–100`.
  A finding with no failure scenario it can write down is a Nit at most.
- Be generous: stage 2 filters. Recall matters more than precision here.

Merge the two lists: dedupe findings that name the same defect (keep the
clearer wording; note `found by A+B`). Agreement is a weak signal, not proof
— both still get verified.

## Step 4: Stage 2 — verifiers

One verifier `Agent` per finding (`subagent_type: general-purpose`, the
verifier model from step 1), all launched in one message. More than 8
findings → group by file into at most 8 verifiers, each judging its group
one finding at a time.

The verifier prompt is **neutral**. It states the claim; it does not say who
made it, how confident they were, or whether you believe it. Never phrase it
as "check whether this is a false positive" or "confirm this bug" — both lean.
Each prompt carries:

- Repo path, merge-base SHA, `git diff <sha>`.
- The claim: `file:line`, what is alleged, the failure scenario.
- The task: decide whether the failure scenario can actually happen in this
  code. Read the cited code, trace the callers that reach it, read the
  relevant tests. When cheap and safe, prove it: run the existing test, or a
  throwaway script/test in the scratchpad that exercises the path. Don't
  modify repo files.
- Required output:
  - **Verdict** —
    - `CONFIRMED` — the scenario is reachable. Evidence: the path that
      reaches it, or the command and output that shows it.
    - `REFUTED` — the scenario cannot happen. Evidence: the specific guard,
      type, caller, or test (`file:line`) that prevents it.
    - `UNCERTAIN` — neither could be shown; say what would settle it.
  - **Impact**, judged separately from the verdict —
    `Critical` (data loss, security, crash or corruption on a reachable
    path) / `Should fix` (wrong behaviour on a reachable path, or a trap
    the next change will fall into) / `Nit` (no behaviour change).
- The burden of proof is symmetric. "Unlikely", "edge case", "probably
  handled upstream", or "minor" are not REFUTED — a finding that is real
  but small is `CONFIRMED` + `Nit`. A REFUTED without a cited `file:line`
  or command output counts as UNCERTAIN.

## Step 5: Show the results

Don't re-judge the verdicts yourself — you're anchored by this conversation.
If you have concrete evidence a verifier missed, add it as a labelled note
on that finding; don't flip the verdict silently.

Print, ranked by impact:

1. **Confirmed** — numbered: `#N impact — file:line — issue — evidence (one
   line)`.
2. **Uncertain** — same format, with what would settle it.
3. **Refuted** — one line each: `file:line — claim — refuted by <file:line>`.
   Listed, not dropped, so a wrong refutation is still visible.

If nothing is confirmed or uncertain, say so in one line and stop.

## Step 6a: Prompt mode — one by one

Go through the **Confirmed** and **Uncertain** findings in order, one at a
time. For each, call `AskUserQuestion` with a single question laid out as
`~/.claude/skills/quiz/QUESTION-FORMAT.md` says (read it before the first
question). Fill the layout from the finding:

```
[*]  #N <impact> · <verdict> · <issue, 3–6 words>  ·  file:line

  • Issue:  <what's wrong>
  • Evidence:  <the verifier's evidence>

-->  How should we resolve #N?
```

- Options (first one is your recommendation, marked `(Recommended)`):
  - **Fix** — apply the suggested resolution (concrete preview of the change
    in `preview`).
  - **Alternative fix** — only when there's a real second approach.
  - **Skip** — not an issue / won't fix.
  - **Defer** — no change now; note it in the summary.

Treat it as a conversation, not a form. If the user answers under "Other",
asks a question, or pushes back, discuss it until the finding is settled,
then act on the decision (make the edit, or note skip/defer) before moving to
the next finding.

## Step 6b: No-prompt mode — one question

No per-finding questions. Summarize, e.g. "5 confirmed, 1 uncertain, 4
refuted. #1, #2 and #5 are easy fixes; #3 needs a decision on X; #6 needs a
test run to settle." Then ask **one** question — whether to apply the easy
fixes — and wait. Do what the user answers; don't edit before that.

## Step 7: Summary

After acting, one line per finding: `#N — fixed | skipped | deferred —
<short note>`. Don't commit unless asked.

## Don't

- Don't answer "review it again" with a fresh full review over the same
  findings — run `verify` mode instead. A second opinion without evidence
  just swaps one bias for the other.
- Don't add more identical verifiers to raise confidence. Past one
  evidence-backed verdict, extra same-prompt votes mostly cost tokens.
- Don't run a debate between reviewers. It costs 2–3× the tokens of
  independent passes and converges on whoever sounds surest.
