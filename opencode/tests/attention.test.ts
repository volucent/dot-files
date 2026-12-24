import { expect, test } from "bun:test"
import { attentionQueue } from "../plugins/workbench/attention"
import type { SessionRow } from "../plugins/workbench/db"

function session(project: string, updated: number): SessionRow {
  return {
    id: project + updated, project, updated, busy: false, unread: true, directory: project,
    title: null, parentID: null, iterating: false, workers: 0, refreshAt: null,
  }
}

test("all pending sessions appear oldest first across projects and worktrees", () => {
  const rows = Array.from({ length: 45 }, (_, i) => session(i % 4 ? "Finance" : "Infra", i))
  rows[1].directory = "/worktrees/one"
  rows[2].directory = "/worktrees/two"
  const { pending, working, recent } = attentionQueue(rows.toReversed(), new Set())
  expect(pending).toEqual(rows)
  expect(working).toEqual([])
  expect(recent).toEqual([])
})

test("waiting children appear once and leave the queue when answered", () => {
  const child = { ...session("a", 3), parentID: "a2", busy: true, unread: false }
  const parent = { ...session("a", 2), busy: true, unread: false }
  const review = session("a", 1)
  const rows = [child, parent, review]
  expect(attentionQueue(rows, new Set([child.id, review.id]))).toEqual({
    pending: [review, child], working: [parent], recent: [],
  })
  expect(attentionQueue(rows, new Set()).pending).toEqual([review])
})

test("working and recent keep recency order as reviews are acknowledged", () => {
  const rows = [4, 3, 2, 1].map(i => ({ ...session("a", i), unread: false, busy: i === 2, iterating: i === 4 }))
  expect(attentionQueue(rows, new Set())).toEqual({
    pending: [], working: [rows[0], rows[2]], recent: [rows[1], rows[3]],
  })
})
