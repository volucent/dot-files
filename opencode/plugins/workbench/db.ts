// Read-only queries against opencode's own SQLite database.
// Shared by the TUI plugin (left session tree, right usage panel).
// Schema facts (opencode v2.5): session_v2 holds the session tree, busy/idle
// times and token totals; session_message rows of type "assistant" carry
// per-message tokens and cost in their JSON `data`.
import { Database } from "bun:sqlite"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ACTIVE_WORKERS, QUEUED_WORK, WORKERS } from "./worker-queries"

export const DB_PATH = process.env.OPENCODE_DB ?? join(homedir(), ".local/share/opencode/opencode.db")

let db: Database | undefined
function open(): Database {
  db ??= new Database(DB_PATH, { readonly: true })
  return db
}

// On this read-only connection data_version changes when another connection commits.
function dataVersion() {
  return (open().query("pragma data_version").get() as { data_version: number }).data_version
}

// A timer can expire without a write; refresh at the first expiry.
export function historyReader<Args extends unknown[], Row extends { refreshAt: number | null }>(
  read: (...args: Args) => Row[],
) {
  let last: { version: number; args: Args; rows: Row[]; expires: number } | undefined
  return (...args: Args) => {
    const version = dataVersion()
    if (last && version === last.version && Date.now() < last.expires && Bun.deepEquals(args, last.args)) return last.rows
    const rows = read(...args)
    const expires = rows.reduce((next, row) => Math.min(next, row.refreshAt ?? Infinity), Infinity)
    last = { version, args, rows, expires }
    return rows
  }
}

// A session's project folder: the main checkout for git projects (so worktree
// sessions group with their project), else the session's own folder.
const PROJECT_DIR = `case when p.vcs = 'git' and p.worktree <> '/' then p.worktree else s.directory end`

const ITERATIONS = readFileSync(new URL("./iterations.sql", import.meta.url), "utf8")

// Use the same state for the review queue and completion sounds, even when
// the TUI hasn't loaded all children (or their children) into its live store.
export function quietCompletion(id: string): boolean {
  return !!open().query(
    `with worker_roots as (
       select id from session_v2 where id = ?1 and parent_id is null and time_archived is null
     )
     select 1 from session_v2 s left join (${WORKERS}) w on w.id = s.id
     where s.id = ?1 and (s.parent_id is not null or w.running > 0 or w.queued
       or s.id in (select id from (${ITERATIONS})))`,
  ).get(id)
}

// A child finishing a pass should be as quiet as the parent running it.
export function iterationUntil(id: string): number | undefined {
  const row = open().query(
    `with recursive ancestors(id, parent_id) as (
       select id, parent_id from session_v2 where id = ?1
       union select s.id, s.parent_id from session_v2 s join ancestors a on s.id = a.parent_id
     )
     select max(until_ms) as deadline from (${ITERATIONS}) where id in (select id from ancestors)`,
  ).get(id) as { deadline: number | null }
  return row.deadline ?? undefined
}

const FAMILY_STATUS = `s.id in (select id from reviews) as unread,
  r.id is not null as iterating, r.refresh_ms as refreshAt, coalesce(w.running, 0) as workers,
  (coalesce(s.time_busy, 0) > coalesce(s.time_idle, 0) or w.running > 0 or w.queued) as busy`

export type SessionRow = {
  id: string
  parentID: string | null
  directory: string
  project: string
  title: string | null
  updated: number
  busy: boolean
  unread: boolean
  iterating: boolean
  refreshAt: number | null
  workers: number
}

// Viewing a thread can update metadata. Only creation and turns count as activity.
const ACTIVITY = `max(s.time_created, coalesce(s.time_busy, 0), coalesce(s.time_idle, 0))`

export type ReviewInbox = {
  since: number
  marks: Record<string, { updated: number; pending: boolean }>
  parked?: Record<string, number>
}

// Use time_viewed once, to import existing unread results without resurfacing
// previously read history. After that a decision belongs to one turn only.
export function initialInbox(db = open()): ReviewInbox {
  const since = Date.now()
  const rows = db.query(
    `select s.id, ${ACTIVITY} as updated from session_v2 s
     where s.parent_id is null and s.time_archived is null and s.id not glob 'ses_hive_*'
       and s.time_idle > coalesce(s.time_viewed, 0) and s.time_idle >= coalesce(s.time_busy, 0)
       and s.idle_outcome in ('succeeded', 'failed')`,
  ).all() as { id: string; updated: number }[]
  return { since, marks: Object.fromEntries(rows.map(({ id, updated }) => [id, { updated, pending: true }])) }
}

export function reviewTarget(id: string, includeChildren = false) {
  return open().query(
    `select ${ACTIVITY} as updated from session_v2 s where id = ?1 and (?2 or parent_id is null) and time_archived is null`,
  ).get(id, Number(includeChildren)) as { updated: number } | null
}

// Collect only outstanding roots, including those outside the recent window.
// A submitted prompt can arrive before the execution's busy timestamp.
export function pendingReviews(snapshot: string, db = open()) {
  return db.query(
    `with marks as materialized (
       select key as id, json_extract(value, '$.updated') as updated, json_extract(value, '$.pending') as pending
       from json_each(?1, '$.marks')
     ), candidates as (
       select id, time_idle as updated from session_v2 where parent_id is null and time_archived is null
         and id not glob 'ses_hive_*' and time_idle >= json_extract(?1, '$.since')
         and time_idle >= coalesce(time_busy, 0) and idle_outcome in ('succeeded', 'failed')
       union select id, updated from marks where pending
       except select id, updated from marks where not pending
     ), worker_roots as materialized (
       select s.id from candidates c join session_v2 s on s.id = c.id
       where s.time_archived is null and s.parent_id is null and c.updated = ${ACTIVITY}
         and not exists (select 1 from session_message msg where msg.session_id = s.id
                         and msg.type = 'user' and msg.time_created > c.updated)
          and not exists (select 1 from (${QUEUED_WORK}) i where i.session_id = s.id and i.time_created > c.updated)
     )
     select s.id, ${ACTIVITY} as updated, r.refresh_ms as refreshAt,
            (s.idle_outcome = 'failed' or (r.id is null and not coalesce(w.running, 0) and not coalesce(w.queued, 0))) as ready
     from worker_roots roots join session_v2 s on s.id = roots.id
     left join (${ITERATIONS}) r on r.id = s.id
     left join (${WORKERS}) w on w.id = s.id
     order by s.id`,
  ).all(snapshot) as { id: string; updated: number; refreshAt: number | null; ready: number }[]
}

export function sessionTree(rootLimit: number, currentRoot: string, waiting: Set<string>, reviews: string, pins: readonly string[] = []): SessionRow[] {
  const rows = open()
    .query(
      `with recursive prompts(id, parent_id) as (
         select id, parent_id from session_v2 where id in (select value from json_each(?3))
         union
         select s.id, s.parent_id from session_v2 s join prompts p on s.id = p.parent_id
       ), reviews(id) as (select value from json_each(?4)),
       runs as (${ITERATIONS}), workers as (${ACTIVE_WORKERS}), visible as (
         select id from (
           select id from session_v2 s
            where parent_id is null and time_archived is null and s.id not in (select id from reviews)
           order by ${ACTIVITY} desc, s.id limit ?1
         )
          union select ?2
          union select value from json_each(?5)
         union select id from prompts
         union select id from runs
         union select id from workers where running > 0 or queued
         union select id from reviews
       )
       select s.id, s.parent_id as parentID, s.directory, ${PROJECT_DIR} as project, s.title,
               ${FAMILY_STATUS}, ${ACTIVITY} as updated
       from session_v2 s left join project p on p.id = s.project_id left join runs r on r.id = s.id
       left join workers w on w.id = s.id
       where s.time_archived is null
          and s.id in (select id from visible)
        order by updated desc, s.id`,
    )
    .all(rootLimit, currentRoot, JSON.stringify([...waiting]), reviews, JSON.stringify(pins)) as any[]
  return rows.map((r) => ({ ...r, busy: Boolean(r.busy), unread: Boolean(r.unread), iterating: Boolean(r.iterating) }))
}

export type Usage = {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  cost: number
  messages: number
  sessions: number
}

const TOTAL_COLUMNS = `
  coalesce(sum(json_extract(data, '$.tokens.input')), 0) as input,
  coalesce(sum(json_extract(data, '$.tokens.output')), 0) as output,
  coalesce(sum(json_extract(data, '$.cost')), 0) as cost,
  count(distinct session_id) as sessions`

const USAGE_COLUMNS = `${TOTAL_COLUMNS},
  coalesce(sum(json_extract(data, '$.tokens.reasoning')), 0) as reasoning,
  coalesce(sum(json_extract(data, '$.tokens.cache.read')), 0) as cacheRead,
  coalesce(sum(json_extract(data, '$.tokens.cache.write')), 0) as cacheWrite,
  count(*) as messages`

// Global totals for today.
type Totals = Pick<Usage, "input" | "output" | "cost" | "sessions">
function usageSince(sinceMs: number) {
  return open()
    .query(`select ${TOTAL_COLUMNS}
            from session_message where type = 'assistant' and time_created >= ?1`)
    .get(sinceMs) as Totals
}

// Usage of a session and all of its descendants.
export function usageOfTree(rootID: string): Usage & { children: number } {
  const row = open()
    .query(
      `with recursive tree(id) as (
         select ?1 union all select s.id from session_v2 s join tree t on s.parent_id = t.id
       )
       select ${USAGE_COLUMNS}, (select count(*) - 1 from tree) as children
       from session_message where type = 'assistant' and session_id in (select id from tree)`,
    )
    .get(rootID) as any
  return row
}

// Keep the growing per-message index separate from OpenCode's read-only DB
// and from settings that would need rewriting in full on every response.
export function modelHistory(path: string) {
  const writer = new Database(path)
  const reader = new Database(DB_PATH, { readonly: true })
  try {
    writer.exec(`pragma busy_timeout = 250;
      create table if not exists versions(message text primary key, alias text, model text)`)
    reader.run("attach database ? as history", [path])
  } catch (error) {
    reader.close()
    writer.close()
    throw error
  }
  return {
    reader,
    record(message: string, alias: string, model: string) {
      writer.query("insert or ignore into versions values (?, ?, ?)").run(message, alias, model)
    },
    version: () => (reader.query("pragma history.data_version").get() as { data_version: number }).data_version,
    close() { reader.close(); writer.close() },
  }
}

type History = ReturnType<typeof modelHistory>

// Tokens per model since `sinceMs`, biggest first. Only replace the original
// alias: a pinned ID in the message always wins over a catalog snapshot.
function modelsSince(sinceMs: number, history?: History): Array<{ provider: string | null; model: string | null; tokens: number }> {
  const id = "json_extract(data, '$.model.id')"
  return (history?.reader ?? open())
    .query(
      `select json_extract(data, '$.model.providerID') as provider,
              ${history ? `coalesce(v.model, ${id})` : id} as model,
              sum(coalesce(json_extract(data, '$.tokens.input'), 0) + coalesce(json_extract(data, '$.tokens.output'), 0)) as tokens
       from session_message
       ${history ? `left join history.versions v on v.message = session_message.id
         and v.alias = ${id} and json_extract(data, '$.model.providerID') = 'claude-agent'` : ""}
       where type = 'assistant' and time_created >= ?1
       group by 1, 2 order by tokens desc, 2`,
    )
    .all(sinceMs) as any[]
}

const WEEK = 7 * 86400_000
export function latestClaudeLimits() {
  const row = open().query(`
    select time_created as at, json_extract(data, '$.native.rateLimit.unifiedWindows') as windows
    from session_message where type = 'assistant' and time_created >= ?
      and json_extract(data, '$.model.providerID') = 'claude-agent'
      and json_type(data, '$.native.rateLimit.unifiedWindows') = 'object'
    order by time_created desc limit 1
  `).get(Date.now() - WEEK) as { at: number; windows: string } | null
  return row ? { at: row.at, windows: JSON.parse(row.windows) } : undefined
}

// Share daily totals across sidebar remounts and expire them at midnight.
export function usageReader(refreshMs: number, history?: History) {
  const load = (day: number, now: number, version: string) => ({
    day, now, version, today: usageSince(day), models: modelsSince(day, history),
  })
  let last: ReturnType<typeof load> | undefined
  return (day: number) => {
    const now = Date.now()
    const version = `${dataVersion()}:${history?.version()}`
    if (!last || day !== last.day || now < last.now ||
        (version !== last.version && now - last.now >= refreshMs)) {
      last = load(day, now, version)
    }
    return last
  }
}

export type ProjectSession = {
  id: string
  directory: string
  title: string | null
  created: number
  updated: number
  busy: boolean
  unread: boolean
  iterating: boolean
  refreshAt: number | null
  workers: number
  modelID?: string
  providerID?: string
  children: number
  tokens: number
}

// The directory includes projects outside the recent window.
export function sessionProjects(): string[] {
  const rows = open().query(
    `select distinct ${PROJECT_DIR} as dir
     from session_v2 s left join project p on p.id = s.project_id
     where s.parent_id is null and s.time_archived is null`,
  ).all() as { dir: string }[]
  return rows.map((r) => r.dir)
}

// Every top-level session in one project (its worktrees included), newest first.
export function projectSessions(directory: string, reviews: string): ProjectSession[] {
  const rows = open()
    .query(
       `with reviews(id) as (select value from json_each(?2)), worker_roots as materialized (
          select s.id from session_v2 s left join project p on p.id = s.project_id
          where ${PROJECT_DIR} = ?1 and s.parent_id is null and s.time_archived is null
        )
        select s.id, s.directory, s.title, s.time_created as created, ${ACTIVITY} as updated,
              ${FAMILY_STATUS},
              json_extract(s.model, '$.id') as modelID, json_extract(s.model, '$.providerID') as providerID,
              coalesce(w.total, 0) as children,
              coalesce(s.tokens_input, 0) + coalesce(s.tokens_output, 0) as tokens
       from worker_roots roots join session_v2 s on s.id = roots.id
       left join (${ITERATIONS}) r on r.id = s.id
       left join (${WORKERS}) w on w.id = s.id
       order by updated desc, s.id`,
    )
    .all(directory, reviews) as any[]
  return rows.map((r) => ({ ...r, busy: Boolean(r.busy), unread: Boolean(r.unread), iterating: Boolean(r.iterating) }))
}

// One session's folder and its project's main folder.
export function sessionLocation(id: string): { directory: string; project: string } | undefined {
  return open()
    .query(
      `select s.directory, ${PROJECT_DIR} as project
       from session_v2 s left join project p on p.id = s.project_id where s.id = ?1`,
    )
    .get(id) as any
}

// Cleanup must include archived children and sessions outside the visible tree.
export function cleanupFamily(id: string) {
  return open().query(
    `with recursive family(id, depth) as (
       select ?1, 0 union all select s.id, f.depth + 1 from session_v2 s join family f on s.parent_id = f.id
     )
     select s.id, s.title, s.project_id as projectID, s.directory, ${PROJECT_DIR} as project,
            coalesce(s.time_busy, 0) > coalesce(s.time_idle, 0)
              or exists(select 1 from session_inbox where session_id = s.id)
              or exists(select 1 from job where session_id = s.id and status = 'running') as busy
     from family f join session_v2 s on s.id = f.id left join project p on p.id = s.project_id
     order by f.depth, s.id`,
  ).all(id) as { id: string; title: string | null; projectID: string; directory: string; project: string; busy: number }[]
}

export function otherSessionUses(directory: string, ids: string[]) {
  return !!open().query(
    `select 1 from session_v2 where (directory = ?1 or instr(directory, ?1 || '/') = 1)
     and id not in (select value from json_each(?2)) limit 1`,
  ).get(directory, JSON.stringify(ids))
}

// Only trust tool metadata, never paths mentioned in prompts or command output.
export function sessionArtifacts(ids: string[]) {
  return open().query(
    `select distinct s.project_id as projectID, json_extract(data, '$.state.metadata.outputPath') as output,
            json_extract(data, '$.state.metadata.shellID') as shell
     from session_part p join session_v2 s on s.id = p.session_id
     where session_id in (select value from json_each(?1)) and type = 'tool'
     and (json_extract(data, '$.state.metadata.outputPath') is not null
          or json_extract(data, '$.state.metadata.shellID') is not null)`,
  ).all(JSON.stringify(ids)) as { projectID: string; output: string | null; shell: string | null }[]
}

// The project of the session worked in most recently (roots and children
// alike), for "new session" when no session is open.
export function lastProject(): string | undefined {
  const row = open()
    .query(
      `select ${PROJECT_DIR} as project from session_v2 s left join project p on p.id = s.project_id
       where s.time_archived is null order by s.time_updated desc limit 1`,
    )
    .get() as { project?: string } | null
  return row?.project ?? undefined
}

// Only the center list needs previews. Read the latest prompt and visible
// answer, never tool output, reasoning, or a reply from an earlier turn.
export function sessionPreview(id: string, db = open()) {
  const prompt = db.query(`
    select seq, substr(json_extract(data, '$.text'), 1, 800) as text
    from session_message where session_id = ?1 and type = 'user' order by seq desc limit 1
  `).get(id) as { seq: number; text: string | null } | null
  const reply = db.query(`
    select substr(json_extract(p.data, '$.text'), 1, 800) as text
    from session_message m join session_part p on p.message_id = m.id
    where m.session_id = ?1 and m.type = 'assistant' and m.seq > ?2 and p.type = 'text'
    order by m.seq desc, p.ordinal desc limit 1
  `).get(id, prompt?.seq ?? -1) as { text: string | null } | null
  const clean = (text?: string | null) => (text ?? "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^[#>\s-]+|[*`]/g, "").replace(/\s+/g, " ").trim()
  return { prompt: clean(prompt?.text), reply: clean(reply?.text) }
}

// A session's title and its first few user messages (cut to 4000 characters
// each), for finding the ticket or MR it is about. Older sessions keep their
// messages in message/part, newer ones in session_message.
export function sessionTexts(id: string): { title: string; messages: string[] } {
  const db = open()
  const title = (db.query(`select title from session_v2 where id = ?1`).get(id) as { title?: string } | null)?.title ?? ""
  let rows = db.query(`
    select substr(json_extract(data, '$.text'), 1, 4000) as text
    from session_message where session_id = ?1 and type = 'user' order by seq limit 3
  `).all(id) as Array<{ text: string | null }>
  if (!rows.length && db.query("select count(*) from sqlite_master where name in ('part','message') having count(*) = 2").get()) {
    rows = db.query(`
      select substr(json_extract(p.data, '$.text'), 1, 4000) as text from part p join message m on m.id = p.message_id
      where p.session_id = ?1 and p.data like '{"type":"text"%' and json_extract(m.data, '$.role') = 'user'
        and coalesce(json_extract(p.data, '$.synthetic'), 0) = 0 limit 4
    `).all(id) as Array<{ text: string | null }>
  }
  return { title, messages: rows.map((r) => r.text ?? "").filter(Boolean).slice(0, 4) }
}

// Stacks often appear in a later reply. Read visible conversation text only,
// excluding tool output, reasoning and injected context.
export function reviewTexts(id: string): string[] {
  const rows = open().query(`
    select json_extract(data, '$.text') as text, seq, 0 as ordinal
    from session_message where session_id = ?1 and type = 'user'
    union all
    select json_extract(p.data, '$.text'), m.seq, p.ordinal
    from session_part p join session_message m on m.id = p.message_id
    where p.session_id = ?1 and p.type = 'text' and m.type = 'assistant'
    order by 2, 3
  `).all(id) as { text: string | null }[]
  return rows.flatMap(({ text }) => text && /[!#]|\/merge_requests\/|\/pull\//.test(text) ? [text] : [])
}

export type Subagent = {
  id: string
  depth: number
  title: string | null
  agent: string | null
  created: number
  busySince: number
  idleAt: number
  busy: boolean
  outcome: string | null
}

const SUBAGENT_TREE = `with recursive tree(id, depth) as (
         select id, 1 from session_v2 where parent_id = ?1 and time_archived is null
         union all
         select s.id, t.depth + 1 from session_v2 s join tree t on s.parent_id = t.id where s.time_archived is null
       )`

export function subagentCount(rootID: string) {
  return (open().query(`${SUBAGENT_TREE} select count(*) as total from tree`).get(rootID) as { total: number }).total
}

// Fetch titles and status only when opening the picker.
export function subagents(rootID: string): Subagent[] {
  const rows = open()
    .query(
      `${SUBAGENT_TREE}
       select s.id, t.depth, s.title, s.agent, s.time_created as created,
              coalesce(s.time_busy, s.time_created) as busySince, coalesce(s.time_idle, 0) as idleAt,
              (coalesce(s.time_busy, 0) > coalesce(s.time_idle, 0)
                 or exists (select 1 from (${QUEUED_WORK}) where session_id = s.id)) as busy, s.idle_outcome as outcome
       from tree t join session_v2 s on s.id = t.id
       order by s.time_created`,
    )
    .all(rootID) as any[]
  return rows.map((r) => ({ ...r, busy: Boolean(r.busy) }))
}

// Top-level sessions started since `sinceMs`, for titling new review sessions.
export function recentRoots(sinceMs: number): Array<{ id: string; directory: string; title: string | null }> {
  return open()
    .query(
      `select id, directory, title from session_v2
       where parent_id is null and time_archived is null and time_created >= ?1`,
    )
    .all(sinceMs) as any[]
}
