import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readChainReviews, reportTitle } from "../plugins/workbench/chain-reviews"

test("the MR inbox matches the daemon's final verdict and distinguishes re-requests", () => {
  const dir = mkdtempSync(join(tmpdir(), "workbench-chain-"))
  const path = join(dir, "reviews.sqlite")
  expect(readChainReviews(path)).toEqual([])
  const db = new Database(path)
  try {
    db.exec("create table jobs(path text primary key, revision text, url text, status text, passes text)")
    const finding = { severity: "should fix", location: "a.ts:1", claim: "A", scenario: "B", reason: "C", verdict: "keep" }
    const insert = db.query("insert into jobs values (?, ?, ?, ?, ?)")
    for (const [i, status] of ["pending", "baseline", "ready", "ready"].entries()) {
      const url = `https://git.example.com/group/subgroup/api/-/merge_requests/${i}`
      const final = i === 3 ? [] : [finding, { ...finding, verdict: "drop" }]
      insert.run(String(i), "abcdef01:base:first", url, status, JSON.stringify([[finding], [], final]))
    }
    const reports = readChainReviews(path)
    expect(reports.map(reportTitle)).toEqual(["MR !3 · 0 findings", "MR !2 · 1 finding"])
    expect(reports[1].project).toBe("api")
    expect(reports[1].findings).toEqual([finding])
    db.exec("update jobs set revision = 'abcdef01:base:second' where path = '2'")
    expect(readChainReviews(path)[1].revision).not.toBe(reports[1].revision)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
