/** @jsxImportSource @opentui/solid */
// Workbench: a Claude-desktop-like layout for opencode, built only on
// opencode's plugin API and its own database (no third-party code).
//
// - Left: every recent session grouped by project, with subsessions nested.
//   opencode has no left-side slot, so this panel is drawn over the built-in
//   vertical tab column (cli.json: tabs.mode "on", tabs.layout "vertical"),
//   which reserves the space. It measures that column, so width changes are
//   picked up; when the column is hidden (home screen) the panel hides too.
// - Right: usage for the session tree, today and the last 7 days, in the
//   sidebar under opencode's own Context section.
// - Status file for the Hammerspoon menu bar (see hammerspoon/opencode.lua).
import { Plugin } from "@opencode/plugin/tui"
import { createSignal, For, Show, onCleanup } from "solid-js"
import { mkdirSync, writeFileSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { sessionTree, usageOfTree, usageSince, modelsSince, type SessionRow, type Usage } from "./db"

const REFRESH_MS = 3000
const ROOT_LIMIT = 40
const STATUS_DIR = join(homedir(), ".local/state/opencode-workbench")

// Slate fallbacks (style/README.md) in case a theme token is missing.
const FALLBACK = { text: "#b0ada8", muted: "#8f8d89", faint: "#6b7079", accent: "#c4a084", busy: "#bfad88", attention: "#b08080", bg: "#181b1f" }

function fmt(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B"
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M"
  if (n >= 1e3) return Math.round(n / 1e3) + "K"
  return String(Math.round(n))
}

function cut(s: string, width: number): string {
  if (width <= 1) return ""
  return s.length <= width ? s : s.slice(0, width - 1) + "…"
}

function startOfDay(): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// Refresh a value on a timer; errors become a message instead of a crash.
function poll<T>(read: () => T, ms = REFRESH_MS): () => { value?: T; error?: string } {
  const run = () => {
    try {
      return { value: read() }
    } catch (e: any) {
      return { error: String(e?.message ?? e) }
    }
  }
  const [state, setState] = createSignal(run())
  const timer = setInterval(() => setState(run()), ms)
  onCleanup(() => clearInterval(timer))
  return state
}

type Row =
  | { kind: "group"; label: string }
  | { kind: "session"; id: string; title: string; depth: number; busy: boolean; more?: number }

function buildRows(sessions: SessionRow[], currentRoot?: string): Row[] {
  const byParent = new Map<string, SessionRow[]>()
  const groups = new Map<string, SessionRow[]>()
  for (const s of sessions) {
    if (s.parentID) {
      const list = byParent.get(s.parentID) ?? []
      list.push(s)
      byParent.set(s.parentID, list)
    } else {
      const list = groups.get(s.directory) ?? []
      list.push(s)
      groups.set(s.directory, list)
    }
  }
  const rows: Row[] = []
  const add = (s: SessionRow, depth: number) => {
    rows.push({ kind: "session", id: s.id, title: s.title ?? (depth ? "Subsession" : "New session"), depth, busy: s.busy })
    const kids = byParent.get(s.id) ?? []
    // Busy subsessions first, then the most recent few.
    const shown = [...kids].sort((a, b) => Number(b.busy) - Number(a.busy) || b.updated - a.updated).slice(0, 3)
    for (const k of shown) if (depth < 2) add(k, depth + 1)
    if (kids.length > shown.length) rows.push({ kind: "session", id: "", title: `${kids.length - shown.length} more`, depth: depth + 1, busy: false, more: kids.length - shown.length })
  }
  // The current session's project goes first, with the current session in it.
  const currentDir = sessions.find((s) => s.id === currentRoot)?.directory
  const ordered = [...groups].sort(([a], [b]) => Number(b === currentDir) - Number(a === currentDir))
  for (const [dir, roots] of ordered) {
    rows.push({ kind: "group", label: basename(dir) || dir })
    const shown = roots.slice(0, 6)
    const pinned = roots.find((r) => r.id === currentRoot)
    if (pinned && !shown.includes(pinned)) shown.push(pinned)
    for (const r of shown) add(r, 0)
  }
  return rows
}

export default Plugin.define({
  id: "local.workbench",
  setup(context) {
    const ctx: any = context
    const color = (pick: (t: any) => string | undefined, fallback: string) => () => {
      try {
        return pick(ctx.theme) ?? fallback
      } catch {
        return fallback
      }
    }
    const c = {
      text: color((t) => t.text?.base, FALLBACK.text),
      muted: color((t) => t.text?.muted, FALLBACK.muted),
      faint: color((t) => t.text?.faint, FALLBACK.faint),
      accent: color((t) => t.markdown?.heading, FALLBACK.accent),
      busy: color((t) => t.text?.feedback?.warning?.base, FALLBACK.busy),
      attention: color((t) => t.text?.feedback?.error?.base, FALLBACK.attention),
      bg: color((t) => t.background?.raised?.base, FALLBACK.bg),
    }
    const currentSession = () => {
      const r = ctx.ui.router.current()
      return r?.type === "session" ? (r.sessionID as string) : undefined
    }
    const tabs = (): any[] => {
      try {
        return ctx.ui.tabs.list() ?? []
      } catch {
        return []
      }
    }

    // ---- Left panel ---------------------------------------------------------
    ctx.ui.slot({
      append: "app",
      render: () => {
        const [box, setBox] = createSignal({ x: 0, y: 0 })
        let anchor: any
        const measure = setInterval(() => {
          if (anchor) setBox({ x: anchor.x ?? 0, y: anchor.y ?? 0 })
        }, 250)
        onCleanup(() => clearInterval(measure))
        const currentRoot = () => {
          const id = currentSession()
          if (!id) return ""
          try {
            return ctx.data.session.root(id) ?? id
          } catch {
            return id
          }
        }
        const tree = poll(() => buildRows(sessionTree(ROOT_LIMIT, currentRoot()), currentRoot()))
        const width = () => Math.max(0, box().x - 1)
        const height = () => Math.max(1, (ctx.renderer?.height ?? 40) - 1)
        const attention = () => new Set(tabs().filter((t) => t.attention).map((t) => t.sessionID))
        const rows = () => (tree().value ?? []).slice(0, height() - 2)
        return (
          <box position="absolute" left={0} top={0} width={1} height={1} ref={(el: any) => (anchor = el)}>
            <Show when={width() >= 16}>
              <box
                position="absolute"
                left={-box().x}
                top={-box().y}
                width={width()}
                height={height()}
                backgroundColor={c.bg()}
                zIndex={50}
                flexDirection="column"
                paddingLeft={1}
              >
                <text fg={c.muted()}>{cut("Sessions", width() - 2)}</text>
                <Show when={tree().error}>
                  <text fg={c.attention()}>{cut("db: " + tree().error, width() - 2)}</text>
                </Show>
                <For each={rows()}>
                  {(row) => {
                    if (row.kind === "group") return <text fg={c.accent()}>{cut("▾ " + row.label, width() - 2)}</text>
                    const indent = "  ".repeat(row.depth + 1)
                    const current = () => row.id === currentSession()
                    const waiting = () => attention().has(row.id)
                    const mark = () => (waiting() ? "! " : row.busy ? "● " : row.depth ? "└ " : "· ")
                    const fg = () => (waiting() ? c.attention() : row.busy ? c.busy() : current() ? c.text() : row.more ? c.faint() : c.muted())
                    return (
                      <box
                        height={1}
                        onMouseDown={() => {
                          if (row.id) ctx.ui.router.navigate({ type: "session", sessionID: row.id })
                        }}
                      >
                        <text fg={fg()} attributes={current() ? 1 : 0}>
                          {cut(indent + mark() + row.title, width() - 2)}
                        </text>
                      </box>
                    )
                  }}
                </For>
              </box>
            </Show>
          </box>
        )
      },
    })

    // ---- Right panel: usage -------------------------------------------------
    ctx.ui.slot({
      append: "sidebar.content",
      render: (input: { sessionID: string }) => {
        const root = () => {
          try {
            return ctx.data.session.root(input.sessionID) ?? input.sessionID
          } catch {
            return input.sessionID
          }
        }
        const stats = poll(() => ({
          tree: usageOfTree(root()),
          today: usageSince(startOfDay()),
          week: usageSince(Date.now() - 7 * 86400_000),
          models: modelsSince(startOfDay()),
        }))
        const line = (label: string, u: Usage | undefined, extra = "") =>
          u ? `${label.padEnd(9)}${fmt(u.input + u.output).padStart(6)} tok${u.cost > 0 ? `  $${u.cost.toFixed(2)}` : ""}${extra}` : label
        return (
          <box flexDirection="column">
            <text fg={c.text()} attributes={1}>
              Usage
            </text>
            <Show when={stats().error}>
              <text fg={c.attention()}>{"db: " + stats().error}</text>
            </Show>
            <Show when={stats().value}>
              {(s) => (
                <box flexDirection="column">
                  <text fg={c.muted()}>{line("Session", s().tree, s().tree.children > 0 ? `  +${s().tree.children} sub` : "")}</text>
                  <text fg={c.faint()}>{`  in ${fmt(s().tree.input)} · out ${fmt(s().tree.output)} · cache ${fmt(s().tree.cacheRead)}`}</text>
                  <text fg={c.muted()}>{line("Today", s().today, `  ${s().today.sessions} ses`)}</text>
                  <text fg={c.muted()}>{line("7 days", s().week, `  ${s().week.sessions} ses`)}</text>
                  <For each={s().models}>
                    {(m) => <text fg={c.faint()}>{`  ${cut(m.model ?? "?", 18).padEnd(18)} ${fmt(m.tokens)}`}</text>}
                  </For>
                </box>
              )}
            </Show>
          </box>
        )
      },
    })

    // ---- Status file for the Hammerspoon menu bar --------------------------
    const file = join(STATUS_DIR, `${process.pid}.json`)
    const writeStatus = () => {
      try {
        mkdirSync(STATUS_DIR, { recursive: true })
        const list = tabs().map((t) => ({ id: t.sessionID, title: t.title, busy: Boolean(t.busy), attention: Boolean(t.attention), active: Boolean(t.active) }))
        writeFileSync(file, JSON.stringify({ pid: process.pid, updated: Date.now(), tabs: list }))
      } catch {}
    }
    writeStatus()
    const statusTimer = setInterval(writeStatus, 2000)
    const stopListen = ctx.data.listen?.(() => writeStatus())
    return () => {
      clearInterval(statusTimer)
      if (typeof stopListen === "function") stopListen()
      rmSync(file, { force: true })
    }
  },
})
