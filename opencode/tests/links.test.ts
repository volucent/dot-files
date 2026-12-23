import { expect, test } from "bun:test"
import { parseRemote, reviewNumbers, reviewUrl, sessionReviews, type Review } from "../plugins/workbench/links"

const remote = parseRemote("git@git.example.org:group/sub/api.git")!

function mr(number: number, sourceRef: string, targetRef: string): Review {
  return { kind: "mr", number, sourceRef, targetRef, url: reviewUrl(remote, number) }
}

test("orders each stack base first, even when the base was created and mentioned last", async () => {
  const reviews = [
    mr(1214, "8:top", "8:middle"), mr(5, "8:other", "8:main"),
    mr(1213, "8:middle", "8:base"), mr(1217, "8:base", "8:main"),
    mr(6, "9:base", "8:main"),
  ]
  const rows = await sessionReviews(".", { branch: "top", remote, reviews }, [])
  expect(rows.map(r => r.number)).toEqual([1217, 1213, 1214, 5, 6])
})

test("keeps mention order for cycles and ambiguous source branches", async () => {
  for (const reviews of [
    [mr(2, "a", "b"), mr(1, "b", "a")],
    [mr(2, "a", "b"), mr(1, "b", "main"), mr(3, "b", "release")],
  ]) {
    expect(await sessionReviews(".", { branch: "a", remote, reviews }, [])).toEqual(reviews)
  }
})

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
