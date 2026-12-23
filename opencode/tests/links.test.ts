import { expect, test } from "bun:test"
import { parseRemote, reviewNumbers, reviewUrl, sessionReviews, type Review } from "../plugins/workbench/links"

const remote = parseRemote("git@git.example.org:group/sub/api.git")!

test("collects a stack in mention order, excluding other projects and unrelated issues", () => {
  expect(reviewNumbers(remote, [
    `Stack: [!21](${reviewUrl(remote, 21)}/diffs) → !19 → MR !23`,
    `!21, merge request #31, ${reviewUrl(remote, 19)}#note_42`,
    `Issue #33, other/repo!34, [MR !35](https://git.example.org/other/repo/-/merge_requests/35)`,
  ])).toEqual([21, 19, 23, 31])
  const github = parseRemote("https://github.com/example/repo.git")!
  expect(reviewNumbers(github, ["PR #2, issue #3, !4", reviewUrl(github, 5)])).toEqual([2, 5])
})

test("keeps unmentioned branch MRs and deduplicates the current MR against the stack", async () => {
  const reviews: Review[] = [22, 21, 24].map(number => ({ kind: "mr", number, url: reviewUrl(remote, number) }))
  const git = { branch: "feature", remote, reviews }
  expect((await sessionReviews(".", git, ["!21 → !22", "!21"])).map(r => r.number)).toEqual([21, 22, 24])
  expect(await sessionReviews(".", git, [])).toEqual(reviews)
})
