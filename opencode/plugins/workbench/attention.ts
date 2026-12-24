import type { SessionRow } from "./db"

// Keep Working and Recent in database order. Pending responses use completion
// time; live questions and approvals only have the session activity timestamp.
export function attentionQueue(sessions: SessionRow[], waiting: Set<string>) {
  const pending: SessionRow[] = []
  const working: SessionRow[] = []
  const recent: SessionRow[] = []
  for (const s of sessions) {
    if (waiting.has(s.id) || (!s.parentID && s.unread)) pending.push(s)
    else if (!s.parentID) {
      if (s.busy || s.iterating) working.push(s)
      else recent.push(s)
    }
  }
  pending.sort((a, b) => a.updated - b.updated || a.id.localeCompare(b.id))
  return { pending, working, recent }
}
