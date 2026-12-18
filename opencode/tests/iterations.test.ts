import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const query = readFileSync(new URL("../plugins/workbench/iterations.sql", import.meta.url), "utf8")

test("timed runs stay quiet through their last scheduled check-in, then return to normal", () => {
  const db = new Database(":memory:")
  db.exec(`create table automation(id integer primary key, session_id, trigger, action,
    time_created, status, next_due_at, expires_at)`)
  const now = Date.now()
  const end = now + 8 * 3600000
  function add(id: string, type: string, due: number, expires: number | null, created = now) {
    db.run("insert into automation values(null, ?, ?, ?, ?, 'active', ?, ?)", [
      id, JSON.stringify({ type }), JSON.stringify(type === "at" ? { type: "prompt", to: { session: id } } : { type: "code" }),
      created, due, expires,
    ])
  }
  const runs = () => Object.fromEntries(db.query(query).values())
  add("loop", "every", now + 60000, end)
  add("wrap", "every", now + 60000, end - 300000)
  add("wrap", "at", end, null, now + 5000)
  add("batch", "at", now + 60000, null)
  add("batch", "at", end, null)
  add("one-off", "at", end, null)
  add("subscription", "cron", end, null)
  add("expired", "every", now - 120000, now - 60000)
  expect(runs()).toEqual({ loop: end, wrap: end, batch: end })
  db.exec("update automation set status='paused' where session_id='loop'")
  db.run("update automation set status='done', next_due_at=null where next_due_at < ?", [end])
  expect(runs()).toEqual({ wrap: end, batch: end })
  db.exec("update automation set status='done' where status='active'")
  expect(runs()).toEqual({})
  db.close()
})
