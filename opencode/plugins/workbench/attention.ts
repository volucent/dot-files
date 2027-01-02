import type { SessionRow } from "./db"

// Keep Working and Recent in database order. Pending responses use completion
// time; live questions and approvals only have the session activity timestamp.
export function attentionQueue(sessions: SessionRow[], waiting: Set<string>, pins: readonly string[] = [], parkedAt: Record<string, number> = {}) {
  const byID = new Map(sessions.map(s => [s.id, s]))
  const pinnedIDs = new Set(pins)
  const parked: SessionRow[] = []
  const pending: SessionRow[] = []
  const working: SessionRow[] = []
  const recent: SessionRow[] = []
  for (const s of sessions) {
    const needsReview = waiting.has(s.id) || (!s.parentID && s.unread)
    // Parking defers just this response/request. Keep its review mark and pin
    // intact so restoring doesn't change either, and never hide a new turn.
    if (needsReview && parkedAt[s.id] === s.updated) {
      parked.push(s)
      pinnedIDs.delete(s.id)
    } else if (pinnedIDs.has(s.id)) continue
    else if (needsReview) pending.push(s)
    else if (!s.parentID) {
      if (s.busy || s.iterating) working.push(s)
      else recent.push(s)
    }
  }
  const pinned = [...pinnedIDs].flatMap(id => byID.get(id) ?? [])
  const oldest = (a: SessionRow, b: SessionRow) => a.updated - b.updated || a.id.localeCompare(b.id)
  return { pinned, pending: pending.sort(oldest), parked: parked.sort(oldest), working, recent }
}
