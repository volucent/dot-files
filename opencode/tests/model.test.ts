import { expect, test } from "bun:test"
import { snapshotModel, usageLabel } from "../plugins/workbench/model"

test("usage resolves Claude aliases by provider and preserves pinned versions without a catalog", () => {
  const catalog = [
    { providerID: "other", id: "opus", name: "Claude Opus 5" },
    { providerID: "claude-agent", id: "opus", name: "Claude Opus 5.6" },
    { providerID: "claude-agent", id: "fable", name: "Claude Fable 5.2" },
  ]
  const resolve = (id: string) => snapshotModel("claude-agent", id, catalog)
  expect(resolve("opus")).toBe("claude-opus-5-6")
  expect(resolve("fable")).toBe("claude-fable-5-2")
  expect(resolve("sonnet")).toBeUndefined()
  expect(resolve("claude-opus-5-5")).toBeUndefined()
  expect(usageLabel("claude-opus-5-5")).toBe("Opus 5.5")
  expect(usageLabel("claude-haiku-4-5-20251001")).toBe("Haiku 4.5")
  expect(usageLabel("opus")).toBe("Opus")
})

test("usage puts GPT family names first and distinguishes speed variants", () => {
  const label = usageLabel
  expect(label("gpt-6.3-astra")).toBe("Astra 6.3")
  expect(label("gpt-6.3-astra-fast")).toBe("Astra 6.3 Fast")
  expect(label("gpt-6.2-astra-ultrafast")).toBe("Astra 6.2 Ultrafast")
  expect(label("gpt-6.2-sol")).toBe("Sol 6.2")
  expect(label("gpt-6.1-terra")).toBe("Terra 6.1")
  expect(label("gpt-6")).toBe("gpt-6")
})
