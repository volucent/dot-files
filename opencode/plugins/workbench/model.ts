// Short model tags for the session list: family letter + version digits,
// e.g. gpt-6.3-astra → A63, claude-opus-5-5 → O55, llama-4-maverick → L4.
// The provider is shown by colour, so Sol (OpenAI, S56) and Sonnet
// (Anthropic, S55) stay apart.

// Family words and their letters. The first one found in the id wins.
const FAMILIES: Array<[string, string]> = [
  ["astra", "A"],
  ["sol", "S"],
  ["opus", "O"],
  ["sonnet", "S"],
  ["haiku", "H"],
  ["fable", "F"],
  ["llama", "L"],
  ["gemini", "G"],
  ["gemma", "g"],
  ["mistral", "M"],
  ["codestral", "C"],
  ["qwen", "Q"],
  ["deepseek", "D"],
  ["grok", "X"],
  ["kimi", "K"],
  ["glm", "Z"],
  ["gpt", "G"],
  ["claude", "C"],
]
// Words that never name the family.
const NOISE = new Set(["models", "latest", "preview", "instruct", "chat", "pro", "mini", "nano", "turbo", "it", "hf"])

export type ModelTag = { tag: string; provider: string }

type CatalogModel = { id: string; providerID: string; name: string }

// Only consult the catalog when a response starts. A later catalog may point
// the same alias at a different version.
export function snapshotModel(provider: string, id: string, catalog: readonly CatalogModel[]) {
  if (provider !== "claude-agent" || !/^(opus|fable|sonnet|haiku)$/.test(id)) return
  const name = catalog.find((m) => m.providerID === provider && m.id === id)?.name
  const match = name?.match(/^Claude (\w+) (\d+(?:\.\d+)?)$/i)
  if (match && match[1].toLowerCase() === id) return `claude-${id}-${match[2].replace(".", "-")}`
}

export function usageLabel(model: string | null) {
  if (!model) return "?"
  const gpt = model.match(/^gpt-(\d+(?:\.\d+)?)-(astra|terra|sol)(?:-(fast|ultrafast))?$/)
  if (gpt) {
    const [, version, family, variant] = gpt
    const title = (word: string) => word[0].toUpperCase() + word.slice(1)
    return `${title(family)} ${version}${variant ? ` ${title(variant)}` : ""}`
  }
  const match = model.match(/^(?:claude-)?(opus|fable|sonnet|haiku)(?:-(\d{1,2})(?:[.-](\d{1,2}))?)?(?:-\d{8})?$/)
  if (!match) return model
  const [, family, major, minor] = match
  const version = [major, minor].filter(Boolean).join(".")
  return family[0].toUpperCase() + family.slice(1) + (version ? ` ${version}` : "")
}

export function modelTag(id: string | undefined, provider = ""): ModelTag | undefined {
  if (!id) return undefined
  const name = id.toLowerCase().split("/").pop()!
  const words = name.split(/[^a-z0-9.]+/).filter(Boolean)
  let letter = FAMILIES.find(([w]) => words.includes(w))?.[1]
  letter ??= words.find((w) => /^[a-z]/.test(w) && !NOISE.has(w))?.[0]?.toUpperCase() ?? "?"
  // Version: the first number, with one following minor digit if present
  // ("6.3", "5-5", "3-5-sonnet" → 63, 55, 35). Date stamps are skipped.
  const m = name.match(/(?:^|[^0-9])(\d{1,2})(?:[.-](\d)(?!\d))?/)
  const version = m ? m[1] + (m[2] ?? "") : ""
  return { tag: (letter + version).slice(0, 3), provider: provider.toLowerCase() }
}
