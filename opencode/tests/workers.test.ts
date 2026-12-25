import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { ACTIVE_WORKERS as activeWorkers, WORKERS as workers } from "../plugins/workbench/worker-queries"

test("a build stays active through nested workers and the handoff to its parent", () => {
  const db = new Database(":memory:")
  db.exec(`
    create table session_v2(id text primary key, parent_id, time_archived, time_busy, time_idle);
    create table session_inbox(session_id, time_created, type, delivery, wake_on_restart, payload);
    create view worker_roots as select id from session_v2 where parent_id is null and time_archived is null;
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
  const active = db.query(activeWorkers)
  expect(active.all()).toEqual([{ id: "root", running: 2, queued: 0 }])
  expect(groups.all()).toEqual([{ id: "root", total: 4, running: 2, queued: 0 }])
  db.exec("update session_v2 set time_idle=4 where id in ('second', 'nested')")
  db.exec("insert into session_inbox(session_id) values ('first'), ('first')")
  expect(active.all()).toEqual([{ id: "root", running: 1, queued: 0 }])
  expect(groups.all()).toEqual([{ id: "root", total: 4, running: 1, queued: 0 }])
  db.exec("update session_inbox set session_id='root'")
  expect(active.all()).toEqual([{ id: "root", running: 0, queued: 1 }])
  expect(groups.all()).toEqual([{ id: "root", total: 4, running: 0, queued: 1 }])
  db.exec("delete from session_inbox")
  db.exec("insert into session_inbox(session_id) values ('unrelated'), ('hidden')")
  expect(active.all()).toEqual([])
  expect(groups.all()).toEqual([{ id: "root", total: 4, running: 0, queued: 0 }])
  db.close()
})

test("cancelled shell notices do not pin idle workers or mask real queued work", () => {
  const db = new Database(":memory:")
  db.exec(`
    create table session_v2(id text primary key, parent_id, time_archived, time_busy, time_idle);
    create table session_inbox(session_id, time_created, type, delivery, wake_on_restart, payload);
    create view worker_roots as select 'root' as id;
    insert into session_v2 values ('root',null,null,1,2), ('a','root',null,1,2), ('b','root',null,1,2);
    insert into session_inbox select id, 3, 'synthetic', 'steer', 0,
      '{"metadata":{"source":"shell","state":"cancelled"}}' from session_v2;
  `)
  const check = (running: number) => {
    const row = { id: "root", running, queued: 0 }
    expect(db.query(activeWorkers).all()).toEqual(running ? [row] : [])
    expect(db.query(workers).all()).toEqual([{ ...row, total: 2 }])
  }
  check(0)
  db.exec("update session_v2 set time_busy = 4 where id = 'a'")
  check(1)
  db.exec("insert into session_inbox values ('b', 4, 'user', 'steer', 0, '{}')")
  check(2)
  db.exec("delete from session_inbox where type='user'; update session_inbox set wake_on_restart=1 where session_id='b'")
  check(2)
  db.exec("update session_inbox set wake_on_restart=0, payload='{}' where session_id='b'")
  check(2)
  db.close()
})
