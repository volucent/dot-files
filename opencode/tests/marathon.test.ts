import { expect, test } from "bun:test"
import { mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { marathonReader } from "../plugins/workbench/marathon"

test("Marathon deadlines follow their owner, expire without writes and clear on cancellation", () => {
  const dir = mkdtempSync(join(tmpdir(), "workbench-marathon-"))
  const read = marathonReader(dir)
  const now = new Date(2026, 11, 27, 1, 47).getTime()
  const end = now + 8 * 3600_000
  const save = (status: string) => {
    writeFileSync(join(dir, "temp"), JSON.stringify({ owner: "ses_a", end: end / 1000, status }))
    renameSync(join(dir, "temp"), join(dir, "0123456789abcdef.json"))
    utimesSync(dir, 1, status === "running" ? 1 : 2)
  }
  try {
    writeFileSync(join(dir, "ffffffffffffffff.json"), "{")
    save("running")
    expect([...read(now)]).toEqual([["ses_a", "09:47"]])
    expect(read(end).size).toBe(0)
    expect(read(now).get("ses_a")).toBe("09:47")
    save("cancelled")
    expect(read(now).size).toBe(0)
  } finally {
    rmSync(dir, { recursive: true })
  }
  expect(read(now).size).toBe(0)
})
