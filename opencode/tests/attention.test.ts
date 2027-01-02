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
    parked: [], pinned: [], pending: [review, child], working: [parent], recent: [],
  })
  expect(attentionQueue(rows, new Set()).pending).toEqual([review])
})

test("working and recent keep recency order as reviews are acknowledged", () => {
  const rows = [4, 3, 2, 1].map(i => ({ ...session("a", i), unread: false, busy: i === 2, iterating: i === 4 }))
  expect(attentionQueue(rows, new Set())).toEqual({
    parked: [], pinned: [], pending: [], working: [rows[0], rows[2]], recent: [rows[1], rows[3]],
  })
})

test("pins appear once in saved order and unpinning restores the current status", () => {
  const review = session("a", 1)
  const working = { ...session("b", 2), unread: false, busy: true }
  const child = { ...session("b", 3), parentID: working.id, unread: false }
  const recent = { ...session("c", 4), unread: false }
  const rows = [recent, child, working, review]
  const waiting = new Set([child.id])
  const pins = [working.id, "deleted", child.id, review.id, recent.id, working.id]
  expect(attentionQueue(rows, waiting, pins)).toEqual({
    parked: [], pinned: [working, child, review, recent], pending: [], working: [], recent: [],
  })
  expect(attentionQueue(rows, waiting, [])).toEqual({
    parked: [], pinned: [], pending: [review, child], working: [working], recent: [recent],
  })
})

test("parking survives reload, hides pins and waiting children, and expires on follow-up", () => {
  const review = session("a", 1)
  const child = { ...session("b", 2), parentID: "root", busy: true, unread: false }
  const waiting = new Set([child.id])
  const saved = JSON.parse(JSON.stringify({ [review.id]: 1, [child.id]: 2 }))
  expect(attentionQueue([child, review], waiting, [child.id], saved)).toEqual({
    parked: [review, child], pinned: [], pending: [], working: [], recent: [],
  })
  const restored = attentionQueue([child, review], waiting, [child.id], {})
  expect(restored.pending).toEqual([review])
  expect(restored.pinned).toEqual([child])
  const next = { ...review, updated: 3 }
  expect(attentionQueue([next], new Set(), [], saved).pending).toEqual([next])
  expect(attentionQueue([{ ...review, unread: false }], new Set(), [], saved).recent).toHaveLength(1)
  expect(attentionQueue([child], new Set(), [], saved).parked).toEqual([])
})
