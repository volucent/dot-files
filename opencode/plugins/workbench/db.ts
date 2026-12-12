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

export type SessionRow = {
  id: string
  parentID: string | null
  directory: string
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
       select id, parent_id as parentID, directory, title, time_updated as updated,
              coalesce(time_busy, 0) > coalesce(time_idle, 0) as busy,
              json_extract(model, '$.id') as modelID, json_extract(model, '$.providerID') as providerID
       from session_v2
       where time_archived is null
         and (id in (select id from roots) or parent_id in (select id from roots))
       order by time_updated desc`,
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
  title: string | null
  created: number
  updated: number
  busy: boolean
  modelID?: string
  providerID?: string
  children: number
  tokens: number
}

// Every top-level session in one project directory, newest first.
export function projectSessions(directory: string): ProjectSession[] {
  const rows = open()
    .query(
      `select s.id, s.title, s.time_created as created, s.time_updated as updated,
              coalesce(s.time_busy, 0) > coalesce(s.time_idle, 0) as busy,
              json_extract(s.model, '$.id') as modelID, json_extract(s.model, '$.providerID') as providerID,
              (select count(*) from session_v2 c where c.parent_id = s.id and c.time_archived is null) as children,
              coalesce(s.tokens_input, 0) + coalesce(s.tokens_output, 0) as tokens
       from session_v2 s
       where s.directory = ?1 and s.parent_id is null and s.time_archived is null
       order by s.time_updated desc`,
    )
    .all(directory) as any[]
  return rows.map((r) => ({ ...r, busy: Boolean(r.busy) }))
}
