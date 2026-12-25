import { execFile } from "node:child_process"
import { statfsSync } from "node:fs"
import { cpus, homedir, totalmem } from "node:os"
import { promisify } from "node:util"

const run = promisify(execFile)
const GiB = 2 ** 30
export const HARDWARE_MS = 5000

function ticks() {
  let busy = 0, idle = 0
  for (const { times } of cpus()) {
    busy += times.user + times.nice + times.sys + times.irq
    idle += times.idle
  }
  return { busy, idle }
}

export function cpuPercent(before: ReturnType<typeof ticks>, after: ReturnType<typeof ticks>) {
  const busy = after.busy - before.busy
  const idle = after.idle - before.idle
  if (busy < 0 || idle < 0 || busy + idle === 0) return "—"
  return `${Math.round(100 * busy / (busy + idle))}%`
}

// Estimate physical RAM in use, excluding file cache and reclaimable pages.
// Count the compressor's physical footprint, not the uncompressed page count.
export function usedMemory(vm: string) {
  const page = Number(vm.match(/page size of (\d+) bytes/)?.[1])
  const pages = (name: string) => Number(vm.match(new RegExp(`^${name}:\\s+(\\d+)`, "m"))?.[1])
  return page * (pages("Anonymous pages") + pages("Pages wired down")
    + pages("Pages occupied by compressor") - pages("Pages purgeable"))
}

// Share samples across rapid session switches, including in-flight vm_stat reads.
export function hardwareReader() {
  let previous: ReturnType<typeof ticks> | undefined
  let last = -Infinity
  let sample: Promise<{ cpu: string; ram: string; disk: string }> | undefined
  return () => {
    const now = performance.now()
    if (sample && now - last < HARDWARE_MS / 2) return sample
    const current = ticks()
    const cpu = previous && now - last < HARDWARE_MS * 3 ? cpuPercent(previous, current) : "—"
    previous = current
    last = now
    let disk = "—"
    try {
      const fs = statfsSync(homedir())
      disk = `${Math.round(fs.bavail * fs.bsize / GiB)} GiB free`
    } catch {}
    sample = run("/usr/bin/vm_stat", { timeout: 1500 }).then(({ stdout }) => {
      const used = usedMemory(stdout)
      const ram = used >= 0 ? `${(used / GiB).toFixed(1)}/${Math.round(totalmem() / GiB)} GiB` : "—"
      return { cpu, ram, disk }
    }, () => ({ cpu, ram: "—", disk }))
    return sample
  }
}
