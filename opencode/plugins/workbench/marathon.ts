import { readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { messageTime } from "./timestamps"

// run.py replaces records atomically, so directory mtime changes on every save.
// Keep only owner/deadline pairs, and check expiry even without another save.
export function marathonReader(dir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "marathon")) {
  let version: number | undefined
  let runs = new Map<string, number>()
  return (now = Date.now()) => {
    try {
      const modified = statSync(dir).mtimeMs
      if (modified !== version) {
        const next = new Map<string, number>()
        for (const file of readdirSync(dir)) {
          if (!/^[a-f0-9]{16}\.json$/.test(file)) continue
          try {
            const { owner, end, status } = JSON.parse(readFileSync(join(dir, file), "utf8"))
            if (status === "running" && typeof owner === "string" && Number.isSafeInteger(end)) {
              next.set(owner, Math.max(next.get(owner) ?? 0, end * 1000))
            }
          } catch {} // Ignore a missing or malformed record without hiding other runs.
        }
        runs = next
        version = modified
      }
    } catch {
      version = undefined
      runs.clear()
    }
    const active = new Map<string, string>()
    for (const [owner, end] of runs) {
      if (end > now && Number.isFinite(new Date(end).getTime())) active.set(owner, messageTime(end, new Date(now)))
    }
    return active
  }
}
