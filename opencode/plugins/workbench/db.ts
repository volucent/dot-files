// Read-only queries against opencode's own SQLite database.
// Shared by the TUI plugin (left session tree, right usage panel).
// Schema facts (opencode v2.5): session_v2 holds the session tree, busy/idle
// times and token totals; session_message rows of type "assistant" carry
// per-message tokens and cost in their JSON `data`.
import { Database } from "bun:sqlite"
import { homedir } from "node:os"
import { join } from "node:path"

export const DB_PATH = process.env.OPENCODE_DB ?? join(homedir(), ".local/share/opencode/opencode.db")

let db: Database | undefined
function open(): Database {
  db ??= new Database(DB_PATH, { readonly: true })
  return db
}

// A session's project folder: the main checkout for git projects (so worktree
// sessions group with their project), else the session's own folder.
const PROJECT_DIR = `case when p.vcs = 'git' and p.worktree <> '/' then p.worktree else s.directory end`

export type SessionRow = {
  id: string
  parentID: string | null
  directory: string
  project: string
  title: string | null
  updated: number
  busy: boolean
  modelID?: string
  providerID?: string
}

// Recent root sessions (always including `pinnedRoot`) plus all their
// children, newest first.
export function sessionTree(rootLimit: number, pinnedRoot = ""): SessionRow[] {
  const rows = open()
    .query(
      `with roots as (
         select id from (
           select id from session_v2
           where parent_id is null and time_archived is null
           order by time_updated desc limit ?1
         )
         union select ?2
       )
       select s.id, s.parent_id as parentID, s.directory, ${PROJECT_DIR} as project, s.title,
              s.time_updated as updated, coalesce(s.time_busy, 0) > coalesce(s.time_idle, 0) as busy,
              json_extract(s.model, '$.id') as modelID, json_extract(s.model, '$.providerID') as providerID
       from session_v2 s left join project p on p.id = s.project_id
       where s.time_archived is null
         and (s.id in (select id from roots) or s.parent_id in (select id from roots))
       order by s.time_updated desc`,
    )
    .all(rootLimit, pinnedRoot) as any[]
  return rows.map((r) => ({ ...r, busy: Boolean(r.busy) }))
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

const USAGE_COLUMNS = `
  coalesce(sum(json_extract(data, '$.tokens.input')), 0) as input,
  coalesce(sum(json_extract(data, '$.tokens.output')), 0) as output,
  coalesce(sum(json_extract(data, '$.tokens.reasoning')), 0) as reasoning,
  coalesce(sum(json_extract(data, '$.tokens.cache.read')), 0) as cacheRead,
  coalesce(sum(json_extract(data, '$.tokens.cache.write')), 0) as cacheWrite,
  coalesce(sum(json_extract(data, '$.cost')), 0) as cost,
  count(*) as messages,
  count(distinct session_id) as sessions`

// Usage of every assistant message since `sinceMs`.
export function usageSince(sinceMs: number): Usage {
  return open()
    .query(`select ${USAGE_COLUMNS} from session_message where type = 'assistant' and time_created >= ?1`)
    .get(sinceMs) as Usage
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

// Tokens per model since `sinceMs`, biggest first.
export function modelsSince(sinceMs: number): Array<{ model: string; tokens: number }> {
  return open()
    .query(
      `select json_extract(data, '$.model.id') as model,
              sum(json_extract(data, '$.tokens.input') + json_extract(data, '$.tokens.output')) as tokens
       from session_message where type = 'assistant' and time_created >= ?1
       group by model order by tokens desc limit 3`,
    )
    .all(sinceMs) as any[]
}

export type ProjectSession = {
  id: string
  directory: string
  title: string | null
  created: number
  updated: number
  busy: boolean
  modelID?: string
  providerID?: string
  children: number
  tokens: number
}

// Every top-level session in one project (its worktrees included), newest first.
export function projectSessions(directory: string): ProjectSession[] {
  const rows = open()
    .query(
      `select s.id, s.directory, s.title, s.time_created as created, s.time_updated as updated,
              coalesce(s.time_busy, 0) > coalesce(s.time_idle, 0) as busy,
              json_extract(s.model, '$.id') as modelID, json_extract(s.model, '$.providerID') as providerID,
              (select count(*) from session_v2 c where c.parent_id = s.id and c.time_archived is null) as children,
              coalesce(s.tokens_input, 0) + coalesce(s.tokens_output, 0) as tokens
       from session_v2 s left join project p on p.id = s.project_id
       where ${PROJECT_DIR} = ?1 and s.parent_id is null and s.time_archived is null
       order by s.time_updated desc`,
    )
    .all(directory) as any[]
  return rows.map((r) => ({ ...r, busy: Boolean(r.busy) }))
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

// Slash commands the user has typed (e.g. /grill-me-with-docs), most used
// first, from both message tables (opencode keeps older sessions in
// message/part and newer ones in session_message). Paths like /Users/… are
// not commands, so only "/word" first tokens count.
export function slashCommands(limit: number): Array<{ name: string; count: number }> {
  const texts = open()
    .query(
      // The raw-JSON prefix test is a cheap pre-filter (the JSON is written
      // without spaces); json_extract then reads only the few rows that pass.
      `select json_extract(p.data, '$.text') as text from part p join message m on m.id = p.message_id
         where p.data like '{"type":"text","text":"/%' and json_extract(m.data, '$.role') = 'user'
       union all
       select json_extract(data, '$.text') from session_message
         where type = 'user' and data like '{"text":"/%'`,
    )
    .all() as Array<{ text: string | null }>
  const counts = new Map<string, number>()
  for (const { text } of texts) {
    const name = (text ?? "").trim().split(/\s+/)[0]
    if (/^\/[a-z][a-z0-9_-]*$/i.test(name)) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, limit)
}
