import { afterAll, expect, setSystemTime, test } from "bun:test"
import { Database } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Exercise the real queries and Git checks against a disposable checkout only.
const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-test-")))
const project = join(root, "main")
const tree = join(root, "worktree", "abcdef", "session")
const output = join(root, "tool-output", "tool_example")
const previous = process.env.OPENCODE_DB
process.env.OPENCODE_DB = join(root, "test.db")
const db = new Database(process.env.OPENCODE_DB)
db.exec("create table session_message(id, session_id, type, time_created, data, seq)")
db.exec("create table session_part(session_id, message_id, ordinal, type, data)")
db.exec("create table session_v2(id, parent_id, directory, project_id default 'abcdef', title, time_busy, time_idle)")
const { cleanupSession, reviewWithAstra } = await import("../plugins/workbench/session-actions")
const { historyReader, usageReader, modelHistory, initialInbox, pendingReviews, reviewTexts, sessionTexts } = await import("../plugins/workbench/db")
afterAll(() => {
  db.close()
  if (previous === undefined) delete process.env.OPENCODE_DB
  else process.env.OPENCODE_DB = previous
  rmSync(root, { recursive: true, force: true })
})

function git(...args: string[]) {
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: root, stdio: "pipe" })
}

test("review persists through viewing, clears on a prompt, and follows each new response", () => {
  const fixture = new Database(":memory:")
  fixture.exec(`
    create table session_v2(id text primary key, parent_id, time_created default 1, time_archived,
      time_busy, time_idle, time_viewed, idle_outcome default 'succeeded');
    create table session_message(session_id, type, time_created);
    create table session_inbox(session_id, time_created, type, delivery, wake_on_restart, payload);
    create table automation(id, session_id, time_created, status, next_due_at, expires_at, trigger, action);
    insert into session_v2(id, parent_id, time_idle, time_viewed) values
      ('read', null, 10, 11), ('waiting', null, 10, 9), ('child', 'waiting', 10, 9),
      ('ses_hive_1', null, 10, 9), ('archived', null, 10, 9);
    update session_v2 set time_archived=20 where id='archived';
  `)
  const inbox = initialInbox(fixture)
  const queue = () => pendingReviews(JSON.stringify(inbox), fixture).filter((r) => r.ready).map((r) => r.id)
  expect(queue()).toEqual(["waiting"])
  fixture.exec("update session_v2 set time_viewed=30")
  expect(queue()).toEqual(["waiting"])
  inbox.marks.waiting.pending = false
  expect(queue()).toEqual([])
  inbox.marks.read = { updated: 10, pending: true }
  expect(queue()).toEqual(["read"])
  fixture.exec("insert into session_message values ('read','user',31)")
  expect(queue()).toEqual([])

  const turn = inbox.since + 100
  fixture.run("update session_v2 set time_idle=?, time_viewed=? where id='waiting'", [turn, turn + 1])
  expect(queue()).toEqual(["waiting"])
  inbox.marks.waiting = { updated: turn, pending: false }
  expect(queue()).toEqual([])
  fixture.run("update session_v2 set time_idle=? where id='waiting'", [turn + 2])
  expect(queue()).toEqual(["waiting"])
  fixture.run("update session_v2 set time_busy=? where id='child'", [turn + 3])
  expect(queue()).toEqual([])
  fixture.run("update session_v2 set time_idle=? where id='child'", [turn + 4])
  expect(queue()).toEqual(["waiting"])
  fixture.run(`insert into session_inbox select id, ?, 'synthetic', 'steer', 0,
    '{"metadata":{"source":"shell","state":"cancelled"}}' from session_v2 where id in ('child','waiting')`, [turn + 5])
  expect(queue()).toEqual(["waiting"])
  fixture.run("insert into session_inbox(session_id,time_created) values ('waiting',?)", [turn + 5])
  expect(queue()).toEqual([])
  fixture.close()
})

test("idle history refreshes on external writes, prompt changes and timer expiry", () => {
  let reads = 0
  let deadline: number | null = null
  const read = historyReader((waiting: Set<string>) => [{ refreshAt: deadline, waiting, revision: ++reads }])
  const idle = read(new Set())
  expect(read(new Set())).toBe(idle)
  const prompt = read(new Set(["child"]))
  expect(prompt).not.toBe(idle)
  expect(read(new Set(["child"]))).toBe(prompt)
  deadline = Date.now() + 60_000
  db.exec("create table history_change(id)")
  const running = read(new Set(["child"]))
  expect(running[0].refreshAt).toBe(deadline)
  expect(read(new Set(["child"]))).toBe(running)
  try {
    setSystemTime(new Date(deadline))
    deadline = null
    const expired = read(new Set(["child"]))
    expect(expired[0].refreshAt).toBeNull()
    expect(read(new Set(["child"]))).toBe(expired)
  } finally {
    setSystemTime()
  }
})

test("review links include later messages and replies but skip tool output and reasoning", () => {
  db.exec(`
    insert into session_message values
      ('question','stack','user',0,'{"text":"Review !5"}',9),
      ('answer','stack','assistant',0,'{}',10);
    insert into session_part values
      ('stack','answer',0,'reasoning','{"text":"!6"}'),
      ('stack','answer',1,'tool','{"text":"!7"}'),
      ('stack','answer',2,'text','{"text":"Opened !8"}');
  `)
  expect(reviewTexts("stack")).toEqual(["Review !5", "Opened !8"])
  expect(sessionTexts("empty").messages).toEqual([])
})

test("daily usage refreshes after writes and at midnight", () => {
  const read = usageReader(3000)
  const day = new Date(2026, 1, 10).getTime()
  const add = (at: number) => db.run("insert into session_message(session_id,type,time_created,data) values('a','assistant',?,?)",
    [at, JSON.stringify({ tokens: { input: 10, output: 5 }, model: { id: "example" } })])
  try {
    setSystemTime(new Date(day))
    add(day - 1)
    const initial = read(day)
    expect(initial.today.input).toBe(0)
    expect(initial.models).toEqual([])
    add(day)
    expect(read(day)).toBe(initial)
    setSystemTime(new Date(day + 3000))
    expect(read(day).today.input).toBe(10)
    expect(read(day).models).toEqual([{ provider: null, model: "example", tokens: 15 }])
    for (const id of ["opus", "fable", "claude-opus-5-5", "sonnet"]) {
      db.run("insert into session_message(session_id,type,time_created,data) values('a','assistant',?,?)",
        [day, JSON.stringify({ model: { providerID: "claude-agent", id }, tokens: { output: 3 } })])
    }
    setSystemTime(new Date(day + 9000))
    expect(read(day).models).toHaveLength(5)
    expect(read(day).models).toContainEqual({ provider: "claude-agent", model: "opus", tokens: 3 })
    setSystemTime(new Date(day + 86400_000))
    expect(read(day + 86400_000).today.input).toBe(0)
  } finally {
    setSystemTime()
  }
})

test("usage keeps versions across alias changes, duplicate events and restarts", () => {
  const path = join(root, "versions.sqlite")
  const day = new Date(2026, 2, 1).getTime()
  for (const [i, id] of ["opus", "opus", "opus", "claude-opus-5-6", "claude-opus-5-5"].entries()) {
    db.run("insert into session_message(id,session_id,type,time_created,data) values(?,'a','assistant',?,?)",
      [`m${i}`, day, JSON.stringify({ model: { providerID: "claude-agent", id }, tokens: { output: 2 ** i } })])
  }
  const first = modelHistory(path)
  first.record("m1", "opus", "claude-opus-5-6")
  first.close()
  const next = modelHistory(path)
  try {
    const read = usageReader(0, next)
    expect(read(day).models.find(m => m.model === "opus")?.tokens).toBe(5)
    for (const id of ["m1", "m2", "m4"]) next.record(id, "opus", "claude-opus-5-7")
    expect(read(day).models.map(m => [m.model, m.tokens])).toEqual([
      ["claude-opus-5-5", 16], ["claude-opus-5-6", 10], ["claude-opus-5-7", 4], ["opus", 1],
    ])
  } finally {
    next.close()
  }
})

test("cleanup requires a fresh confirmation, keeps shared files, and moves the conversation before removing its worktree", async () => {
  git("init", project)
  git("-C", project, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-m", "Initial")
  git("-C", project, "worktree", "add", "--detach", tree)
  writeFileSync(join(tree, "scratch.txt"), "untracked")
  mkdirSync(join(root, "tool-output"))
  writeFileSync(output, "temporary")
  writeFileSync(output + "2", "unrelated")
  db.exec(`
    create table project(id, vcs, worktree);
    create table session_inbox(session_id);
    create table job(session_id, status);
  `)
  db.run("insert into project values ('abcdef','git',?)", [project])
  const add = (id: string, parent: string | null) =>
    db.run("insert into session_v2(id,parent_id,directory) values (?,?,?)", [id, parent, tree])
  add("root", null)
  add("child", "root")
  db.run("insert into session_part(session_id,type,data) values ('child','tool',?)", [JSON.stringify({ state: { metadata: { outputPath: output } } })])
  let confirm = () => false
  let fail = false
  let deleted = false
  const moves: string[] = []
  let deleting = false
  const ctx = {
    client: {
      worktree: {
        list: () => [{ directory: tree, strategy: "git" }],
        remove: ({ directory, force }: any) => {
          expect(directory).toBe(tree)
          expect(force).toBe(true)
          expect(db.query("select id from session_v2 where directory = ?").all(tree)).toHaveLength(deleting ? 2 : 0)
          if (fail) throw new Error("removal failed")
          git("-C", project, "worktree", "remove", "--force", tree)
        },
      },
      session: {
        get: () => ({ projectID: "abcdef", location: db.query("select directory from session_v2 where id='root'").get() }),
        move: ({ sessionID, directory }: any) => {
          moves.push(sessionID)
          db.run("update session_v2 set directory=? where id=? or parent_id=?", [directory, sessionID, sessionID])
        },
        remove: () => { deleted = true },
      },
    },
    ui: { dialog: { confirm: () => confirm() }, toast: { show() {} }, router: { current: () => ({}) }, tabs: {} },
  }
  await cleanupSession(ctx, "root", true)
  expect(deleted).toBe(false)
  expect(existsSync(output)).toBe(true)
  db.run("update session_v2 set time_busy=1 where id='child'")
  await expect(cleanupSession(ctx, "root", true)).rejects.toThrow("finish")
  db.run("update session_v2 set time_idle=2 where id='child'")
  confirm = () => { add("other", null); return true }
  await expect(cleanupSession(ctx, "root", true)).rejects.toThrow("changed")
  expect(existsSync(tree)).toBe(true)
  db.run("delete from session_v2 where id='other'")
  confirm = () => true
  fail = true
  await expect(cleanupSession(ctx, "root", false)).rejects.toThrow("removal failed")
  expect(deleted).toBe(false)
  expect(db.query("select id from session_v2 where directory=?").all(tree)).toHaveLength(2)
  fail = false
  moves.length = 0
  await cleanupSession(ctx, "root", false)
  expect(moves).toEqual(["root"])
  expect(deleted).toBe(false)
  expect(existsSync(tree)).toBe(false)
  expect(existsSync(output)).toBe(false)
  expect(existsSync(output + "2")).toBe(true)
  git("-C", project, "worktree", "add", "--detach", tree)
  writeFileSync(join(tree, "scratch.txt"), "untracked")
  db.run("update session_v2 set directory=?", [tree])
  deleting = true
  moves.length = 0
  await cleanupSession(ctx, "root", true)
  expect(moves).toEqual([])
  expect(existsSync(tree)).toBe(false)
  expect(deleted).toBe(true)
  expect(existsSync(project)).toBe(true)

  // A failed session deletion must not leave surviving chats in a missing folder.
  git("-C", project, "worktree", "add", "--detach", tree)
  writeFileSync(join(tree, "scratch.txt"), "untracked")
  ctx.client.session.remove = () => { throw new Error("delete failed") }
  await expect(cleanupSession(ctx, "root", true)).rejects.toThrow("delete failed")
  expect(moves).toEqual(["root"])
  expect(db.query("select id from session_v2 where directory=?").all(project)).toHaveLength(2)
})

test("sub-review prompts a linked Astra child, never the active conversation", async () => {
  const calls: any[] = []
  await reviewWithAstra({ session: {
    create: (input: any) => { calls.push(input); return { id: "child" } },
    prompt: (input: any) => calls.push(input),
  } }, "parent")
  expect(calls[0]).toMatchObject({ parentID: "parent", model: { providerID: "openai", id: "gpt-6.3-astra" } })
  expect(calls[1].sessionID).toBe("child")
})
