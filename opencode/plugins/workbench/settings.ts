// Workbench settings, kept per machine (not in dot-files) because they name
// local project folders: ~/.local/state/opencode-workbench/settings.json
// Plain module: only the plugin's entry file can import solid-js, so tui.tsx
// wraps these in a signal.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

const FILE = join(homedir(), ".local/state/opencode-workbench/settings.json")

export type Settings = { projects: Record<string, { worktree?: boolean; weight?: 1 | 2 }> }

export function loadSettings(): Settings {
  try {
    const parsed = JSON.parse(readFileSync(FILE, "utf8"))
    return { projects: parsed?.projects ?? {} }
  } catch {
    return { projects: {} }
  }
}

export function saveSettings(next: Settings) {
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(FILE, JSON.stringify(next, null, 2) + "\n")
}
