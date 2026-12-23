import { expect, test } from "bun:test"
import { attentionPage, attentionQueue } from "../plugins/workbench/attention"
import type { SessionRow } from "../plugins/workbench/db"

function session(project: string, updated: number, busy = false): SessionRow {
  return {
    id: project + updated, project, updated, busy, unread: !busy, directory: project,
    title: null, parentID: null, iterating: false, workers: 0, refreshAt: null,
  }
}

test("12 pending across four projects, twice the weight, then six completions", () => {
  const read = attentionQueue()
  const rows = [
    ...Array.from({ length: 18 }, (_, i) => session("Finance", i, i >= 8)),
    ...Array.from({ length: 6 }, (_, i) => session("OpenCode", i, i >= 2)),
    ...Array.from({ length: 3 }, (_, i) => session("Infra", i, true)),
    session("Analytics", 0, true),
  ]
  const waiting = new Set(["Infra0", "Analytics0"])
  const before = read(rows, waiting)
  expect(before.count).toBe(12)
  expect(before.working.length).toBe(16)
  const slots = (data: typeof before, weight = 1) =>
    attentionPage(data, 5, 0, (key) => key === "OpenCode" ? weight : 1).slots
      .map(({ session, more }) => [session.id, more])
  expect(slots(before)).toEqual([["Analytics0", 0], ["Finance0", 7], ["Infra0", 0], ["OpenCode0", 1]])
  expect(slots(before, 2).map(([id]) => id)).toEqual(["Analytics0", "Finance0", "Infra0", "OpenCode0", "OpenCode1"])
  const after = read(rows.toReversed().map((s) =>
    (s.project === "Finance" && s.updated >= 13) || s.id === "Infra2"
      ? { ...s, busy: false, unread: true } : s), waiting)
  expect(after.count).toBe(18)
  expect(after.working.length).toBe(10)
  expect(slots(after)).toEqual([["Analytics0", 0], ["Finance0", 12], ["Infra0", 1], ["OpenCode0", 1]])
})

test("narrow capacity guarantees first rows before second rows and pages remaining projects", () => {
  const data = attentionQueue()(["a", "b", "c", "d", "e"].flatMap((p) =>
    [session(p, 1), session(p, 2)]), new Set())
  const view = (page: number) => attentionPage(data, 3, page, () => 2)
  expect(view(0).slots.map((s) => s.session.id)).toEqual(["a1", "b1", "c1"])
  expect(view(0).hidden).toBe(2)
  expect(view(1).slots.map((s) => s.session.id)).toEqual(["d1", "d2", "e1"])
  expect(view(9).page).toBe(1)
})

test("waiting children open directly ahead of older reviews, worktrees share a slot", () => {
  const child = { ...session("a", 3, true), parentID: "a2", directory: "/other/worktree" }
  const read = attentionQueue()
  const rows = [child, session("a", 2, true), session("a", 1)]
  expect(read(rows, new Set([child.id])).queues.get("a")?.map((s) => s.id)).toEqual(["a3", "a1"])
  expect(read(rows, new Set()).queues.get("a")?.map((s) => s.id)).toEqual(["a1"])
})
