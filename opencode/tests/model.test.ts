import { expect, test } from "bun:test"
import { usageLabel } from "../plugins/workbench/model"

test("usage resolves Claude aliases by provider and preserves pinned versions without a catalog", () => {
  const catalog = [
    { providerID: "other", id: "opus", name: "Claude Opus 5" },
    { providerID: "claude-agent", id: "opus", name: "Claude Opus 5.6" },
    { providerID: "claude-agent", id: "fable", name: "Claude Fable 5.2" },
  ]
  const label = (id: string) => usageLabel("claude-agent", id, catalog)
  expect(label("opus")).toBe("Opus 5.6")
  expect(label("fable")).toBe("Fable 5.2")
  expect(label("claude-opus-5-5")).toBe("Opus 5.5")
  expect(label("claude-haiku-4-5-20251001")).toBe("Haiku 4.5")
  expect(label("sonnet")).toBe("Sonnet")
})

test("usage puts GPT family names first and distinguishes speed variants", () => {
  const label = (id: string) => usageLabel("openai", id, [])
  expect(label("gpt-6.3-astra")).toBe("Astra 6.3")
  expect(label("gpt-6.3-astra-fast")).toBe("Astra 6.3 Fast")
  expect(label("gpt-6.2-astra-ultrafast")).toBe("Astra 6.2 Ultrafast")
  expect(label("gpt-6.2-sol")).toBe("Sol 6.2")
  expect(label("gpt-6.1-terra")).toBe("Terra 6.1")
  expect(label("gpt-6")).toBe("gpt-6")
})
