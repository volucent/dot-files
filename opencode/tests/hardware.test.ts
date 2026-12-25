import { expect, test } from "bun:test"
import { cpuPercent, usedMemory } from "../plugins/workbench/hardware"

test("CPU uses the sampled interval and skips reset or unchanged counters", () => {
  const before = { busy: 1000, idle: 100 }
  expect(cpuPercent(before, { busy: 1025, idle: 175 })).toBe("25%")
  expect(cpuPercent(before, before)).toBe("—")
  expect(cpuPercent(before, { busy: 10, idle: 120 })).toBe("—")
})

test("RAM uses the Mac's page size and physical compressor footprint", () => {
  const vm = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Anonymous pages: 100.
File-backed pages: 80.
Pages wired down: 20.
Pages purgeable: 5.
Pages stored in compressor: 50.
Pages occupied by compressor: 10.`
  expect(usedMemory(vm)).toBe(125 * 16384)
  expect(usedMemory(vm.replace("16384", "4096"))).toBe(125 * 4096)
  expect(usedMemory("")).toBeNaN()
})
