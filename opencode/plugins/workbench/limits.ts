import { spawn } from "node:child_process"
import { homedir } from "node:os"
import { createInterface } from "node:readline"

export type Meter = { window: string; left: number; reset: number }

function meter(window: string, used: unknown, reset: unknown): Meter[] {
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0 ||
      typeof reset !== "number" || !Number.isFinite(reset)) return []
  return [{ window, left: Math.max(0, 100 - Math.round(used)), reset: reset * 1000 }]
}

export function codexMeters(limits: any) {
  return [limits?.primary, limits?.secondary].flatMap((w) => {
    const minutes = w?.windowDurationMins
    if (!Number.isInteger(minutes) || minutes <= 0) return []
    const label = minutes === 10080 ? "week" : minutes % 60 ? `${minutes}m` : `${minutes / 60}h`
    return meter(label, w.usedPercent, w.resetsAt)
  })
}

export function claudeMeters(windows: any) {
  return [["five_hour", "5h"], ["seven_day", "week"]].flatMap(([key, label]) => {
    const w = windows?.[key]
    return typeof w?.utilization === "number" ? meter(label, 100 * w.utilization, w.resetsAt) : []
  })
}

export function limitLine(provider: string, m: Meter) {
  const d = new Date(m.reset)
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  return `${provider.padEnd(6)} ${m.window.padEnd(4)} ${String(m.left).padStart(3)}%  ${day} ${time}`
}

// The signed-in CLI manages authentication. Only request account limits,
// then close the stdio server; never start a model turn or a persistent daemon.
export async function readCodexLimits(signal: AbortSignal) {
  const child = spawn("codex", ["app-server"], {
    cwd: homedir(), stdio: ["pipe", "pipe", "ignore"], signal, timeout: 12_000,
  })
  const lines = createInterface({ input: child.stdout })
  child.on("error", () => lines.close())
  child.stdin.on("error", () => lines.close())
  const send = (msg: object) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n")
  try {
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "workbench", version: "1" } } })
    for await (const line of lines) {
      const msg = JSON.parse(line)
      if (msg.error) break
      if (msg.id === 1) {
        send({ method: "initialized" })
        send({ id: 2, method: "account/rateLimits/read" })
      }
      if (msg.id === 2) return codexMeters(msg.result?.rateLimits)
    }
    return []
  } finally {
    lines.close()
    child.stdin.end()
    child.kill()
  }
}
