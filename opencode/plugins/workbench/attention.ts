import type { SessionRow } from "./db"

export type Slot = { session: SessionRow; more: number; weight: number }

// Keep a project's position across bursts of activity. Only retain projects
// with outstanding work. A waiting child is itself the navigation target.
export function attentionQueue() {
  let order: string[] = []
  return (sessions: SessionRow[], waiting: Set<string>) => {
    const queues = new Map<string, SessionRow[]>()
    const working: SessionRow[] = []
    const recent: SessionRow[] = []
    let count = 0
    for (const s of sessions) {
      if (waiting.has(s.id) || (!s.parentID && s.unread)) {
        const queue = queues.get(s.project) ?? []
        queue.push(s)
        queues.set(s.project, queue)
        count++
      } else if (!s.parentID) {
        if (s.busy || s.iterating) working.push(s)
        else recent.push(s)
      }
    }
    order = order.filter((key) => queues.has(key))
    const known = new Set(order)
    order = order.concat([...queues.keys()].filter((key) => !known.has(key)).sort())
    for (const queue of queues.values()) {
      queue.sort((a, b) => Number(waiting.has(b.id)) - Number(waiting.has(a.id))
        || a.updated - b.updated || a.id.localeCompare(b.id))
    }
    return { order, queues, working, recent, count }
  }
}

export function attentionPage(
  data: ReturnType<ReturnType<typeof attentionQueue>>,
  capacity: number, requested: number, weightOf: (key: string) => number,
) {
  const pages = Math.max(1, Math.ceil(data.order.length / capacity))
  const page = Math.min(requested, pages - 1)
  const keys = data.order.slice(page * capacity, (page + 1) * capacity)
  // Allocate every project's first row before honoring any extra weight.
  let spare = capacity - keys.length
  const slots: Slot[] = []
  for (const key of keys) {
    const queue = data.queues.get(key)!
    const weight = weightOf(key)
    const extra = weight === 2 && queue.length > 1 && spare > 0
    if (extra) spare--
    slots.push({ session: queue[0], more: queue.length - (extra ? 2 : 1), weight })
    if (extra) slots.push({ session: queue[1], more: 0, weight: 0 })
  }
  return { slots, page, pages, hidden: data.order.length - keys.length }
}
