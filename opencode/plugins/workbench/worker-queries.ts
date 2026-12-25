import { readFileSync } from "node:fs"

// Restart cancellation notices can stay in an idle session's inbox indefinitely.
// They cannot wake it. Keep other messages (including unknown payloads) and
// let the independent busy/idle timestamps cover sessions still executing.
export const QUEUED_WORK = `
  select session_id, time_created from session_inbox
  where case when type = 'synthetic' and delivery = 'steer' and wake_on_restart = 0
    and json_valid(payload)
    then (json_extract(payload, '$.metadata.source') = 'shell'
      and json_extract(payload, '$.metadata.state') = 'cancelled') is not true
    else 1 end`

function workerQuery(file: string) {
  const sql = readFileSync(new URL(file, import.meta.url), "utf8")
  return `with queued_work as (${QUEUED_WORK}) select * from (${sql})`
}

export const WORKERS = workerQuery("./workers.sql")
export const ACTIVE_WORKERS = workerQuery("./active-workers.sql")
