import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const workers = readFileSync(new URL("../plugins/workbench/workers.sql", import.meta.url), "utf8")

test("a build stays active through nested workers and the handoff to its parent", () => {
  const db = new Database(":memory:")
  db.exec(`
    create table session_v2(id text primary key, parent_id, time_archived, time_busy, time_idle);
    create table session_inbox(session_id);
    insert into session_v2 values
      ('root', null, null, 1, 2),
      ('first', 'root', null, 1, 2),
      ('nested', 'first', null, 3, null),
      ('second', 'root', null, 3, 2),
      ('empty', 'root', null, null, null),
      ('archived', 'root', 4, 3, null),
      ('hidden', 'archived', null, 3, null),
      ('unrelated', null, null, 5, null);
  `)
  const groups = db.query(workers)
  expect(groups.all()).toEqual([{ id: "root", total: 4, running: 2, queued: 0 }])
  db.exec("update session_v2 set time_idle=4 where id in ('second', 'nested')")
  db.exec("insert into session_inbox values ('first'), ('first')")
  expect(groups.all()).toEqual([{ id: "root", total: 4, running: 1, queued: 0 }])
  db.exec("update session_inbox set session_id='root'")
  expect(groups.all()).toEqual([{ id: "root", total: 4, running: 0, queued: 1 }])
  db.exec("delete from session_inbox")
  expect(groups.all()).toEqual([{ id: "root", total: 4, running: 0, queued: 0 }])
  db.close()
})
