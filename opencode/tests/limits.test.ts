import { expect, test } from "bun:test"
import { claudeMeters, codexMeters, limitLine } from "../plugins/workbench/limits"

test("Codex identifies the window by duration even for weekly-only accounts", () => {
  const week = { usedPercent: 24, windowDurationMins: 10080, resetsAt: 1798359935 }
  expect(codexMeters({ primary: week, secondary: null })).toEqual([
    { window: "week", left: 76, reset: 1798359935000 },
  ])
  expect(codexMeters({ primary: { ...week, windowDurationMins: 300 }, secondary: week })
    .map(m => m.window)).toEqual(["5h", "week"])
  expect(codexMeters({ primary: { windowDurationMins: 300 } })).toEqual([])
})

test("Claude reports fractions, including zero; sidebar reset times use local time", () => {
  const resetsAt = new Date(2026, 11, 22, 9, 20).getTime() / 1000
  const meters = claudeMeters({
    five_hour: { utilization: 0, resetsAt },
    seven_day: { utilization: 0.08, resetsAt },
  })
  expect(meters.map(m => m.left)).toEqual([100, 92])
  expect(limitLine("Claude", meters[0])).toBe("Claude 5h   100%  Tue 09:20")
  expect(claudeMeters({ five_hour: { utilization: null, resetsAt } })).toEqual([])
})
