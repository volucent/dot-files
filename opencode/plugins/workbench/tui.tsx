/** @jsxImportSource @opentui/solid */
// Workbench: a Claude-desktop-like layout for opencode, built only on
// opencode's plugin API and its own database (no third-party code).
//
// - Left: recent sessions across projects, or an alphabetical project directory.
//   To review survives navigation. Reply, click ✓, or use Ctrl+X V to clear
//   a response. The shortcut also puts the current thread back in the queue.
//   Completed MR reports share this queue. Reopen reviewed reports from
//   Ctrl+P → Chain Reviewer inbox while the daemon still lists them.
//   opencode has no left-side slot, so this panel is drawn over the built-in
//   vertical tab column (cli.json: tabs.mode "on", tabs.layout "vertical"),
//   which reserves the space. It measures that column, so width changes are
//   picked up; when the column is hidden (home screen) the panel hides too.
// - Click a project in the left panel to open a page listing all of its
//   sessions (scroll, ↑↓/jk, enter to open, esc to go back).
// - New sessions start in a fresh git worktree by default (Ctrl+X N, which ⌘N
//   sends). Opt the next one out in the right panel; set a project's default
//   on its page. Project history includes worktrees (⎇).
// - The repo a new session goes to follows what you are looking at, not where
//   opencode was started: the open session's project, the open project page,
//   or else the project you worked in last. The right panel names it, the left
//   panel highlights it in Projects, and "+" starts a session there.
// - Right panel footer: for a worktree session, the repo it belongs to.
// - Right: the session's Linear ticket and its GitLab/GitHub MR, PR or branch
//   (click to open), worktree status, and usage
//   for the session tree, today and the last 7 days, under opencode's own
//   Context section.
// - Middle: original repo and session title above the conversation, and
//   "Jump to my last prompt" above the prompt box.
// - A small grey lizard at the bottom of the left panel that blinks now and then.
// - Status file for the Hammerspoon menu bar (see hammerspoon/opencode.lua).
import { Plugin } from "@opencode/plugin/tui"
import { useKeyboard } from "@opentui/solid"
import { createEffect, createMemo, createSelector, createSignal, For, Show, on, onCleanup, untrack } from "solid-js"
import { mkdirSync, writeFileSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { modelTag, snapshotModel, usageLabel } from "./model"
import { claudeMeters, limitLine, readCodexLimits, type Meter } from "./limits"
import { stableRows, threadTitle } from "./rows"
import { readChainReviews, reportTitle, type ChainReview } from "./chain-reviews"
import { FROG_FRAMES, FROG_PALETTE } from "./frog"
import { loadTitled, markTitled, reviewTitle } from "./titles"
import { loadSettings, saveSettings, type Settings } from "./settings"
import { cleanupSession, reviewWithAstra } from "./session-actions"
import { gitInfo, reviewByNumber, reviewNumber, linearTicket, linearUrl, branchUrl, openUrl, installFinderLinks, openLocal, type Remote, type Review } from "./links"
import {
  historyReader, sessionTree, sessionProjects, projectSessions, sessionLocation, sessionTexts,
  usageOfTree, usageReader, modelHistory, latestClaudeLimits, lastProject, subagents, recentRoots, cleanupFamily, iterationUntil,
  initialInbox, pendingReviews, reviewTarget, type ReviewInbox, type SessionRow, type Subagent, type Usage,
} from "./db"

const REFRESH_MS = 3000
const PROJECT_REFRESH_MS = 30_000
const ROOT_LIMIT = 40
// Last measured position of the tab column, kept across slot re-creation.
let lastBox = { x: 0, y: 0 }
const STATUS_DIR = join(homedir(), ".local/state/opencode-workbench")

const PAGE = "project"
const REPORT = "workbench-chain-review"

// Model tag colour by provider (Slate palette).
const PROVIDER_COLOR: Record<string, string> = { anthropic: "#c4a084", openai: "#8aaa96", meta: "#8a9cba", "meta-llama": "#8a9cba", google: "#84a8ae", vertex: "#84a8ae" }
const OTHER_PROVIDER = "#a898b8"

// Slate fallbacks (style/README.md) in case a theme token is missing.
const FALLBACK = { text: "#b0ada8", muted: "#8f8d89", faint: "#6b7079", accent: "#c4a084", busy: "#bfad88", attention: "#b08080", bg: "#181b1f", selected: "#22272c" }

// Pixel rows → lines of runs: two pixel rows per line using "▀" (top pixel as
// text colour, bottom as background), "▄" when only the bottom is set, space
// when neither. Neighbouring cells with the same look share one run.
type Run = { text: string; fg?: string; bg?: string }
function halfBlocks(pixels: readonly string[], palette: Record<string, string>): Run[][] {
  const lines: Run[][] = []
  for (let y = 0; y < pixels.length; y += 2) {
    const top = pixels[y]
    const bottom = pixels[y + 1] ?? ""
    const runs: Run[] = []
    for (let x = 0; x < top.length; x++) {
      const t = palette[top[x]]
      const b = palette[bottom[x] ?? "."]
      const cell: Run = t ? { text: "▀", fg: t, bg: b } : b ? { text: "▄", fg: b } : { text: " " }
      const last = runs[runs.length - 1]
      if (last && last.text[0] === cell.text && last.fg === cell.fg && last.bg === cell.bg) last.text += cell.text
      else runs.push(cell)
    }
    lines.push(runs)
  }
  return lines
}
// The lizard is drawn in greys just off the panel background, so it is there
// without drawing the eye: each colour keeps only its brightness, scaled down
// to MUTE of its distance from the background.
const MUTE = 0.2
function muted(palette: Record<string, string>, bg: string): Record<string, string> {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const lum = ([r, g, b]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
  const base = rgb(/^#[0-9a-f]{6}$/i.test(bg) ? bg : "#181b1f")
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(palette)) {
    const delta = (lum(rgb(v)) - lum(base)) * MUTE
    out[k] = "#" + base.map((c) => Math.max(0, Math.min(255, Math.round(c + delta))).toString(16).padStart(2, "0")).join("")
  }
  return out
}
type FrogFrame = keyof typeof FROG_FRAMES
const frogCache = new Map<string, Record<FrogFrame, Run[][]>>()
function frogLines(bg: string): Record<FrogFrame, Run[][]> {
  let lines = frogCache.get(bg)
  if (!lines) {
    const palette = muted(FROG_PALETTE, bg)
    lines = Object.fromEntries(
      Object.entries(FROG_FRAMES).map(([name, pixels]) => [name, halfBlocks(pixels, palette)]),
    ) as Record<FrogFrame, Run[][]>
    frogCache.set(bg, lines)
  }
  return lines
}
const FROG_HEIGHT = 11 // 10 lines plus a blank line above

// The session title box at the top of opencode's right panel. There is no
// option or slot for it, so it is found from one of our own sidebar sections:
// walk up to the panel's scrollbox and take the panel's first child, which is
// the title box (one child, a few rows high). Returns undefined if the layout
// is not what this expects, so an opencode update can't hide the wrong thing.
// opencode draws the right panel 42 columns wide, with no setting for it.
// The plugin narrows it to this; the panel pads 2 columns each side and the
// content box 1 more on the right, which leaves PANEL_TEXT for our rows.
const PANEL_WIDTH = 34
const PANEL_TEXT = PANEL_WIDTH - 5

// The right panel's own box (title, sections, footer), found from a renderable inside it.
function sidebarBox(el: any): any {
  for (let node = el; node?.parent; node = node.parent) {
    const kids = node.parent.getChildren?.() ?? []
    if (kids.length === 3 && kids[1] === node) return node.parent
  }
  return undefined
}

// Narrow the right panel and the column that holds it. opencode sets the
// column back to 42 when the layout changes, so this runs on a timer.
function narrowSidebar(el: any) {
  const box = sidebarBox(el)
  if (!box) return
  if (box.width !== PANEL_WIDTH) box.width = PANEL_WIDTH
  const column = box.parent
  if (column && column.width !== PANEL_WIDTH && column.getChildren?.().length === 1) column.width = PANEL_WIDTH
}

function sidebarTitleBox(el: any): any {
  for (let node = el; node?.parent; node = node.parent) {
    const kids = node.parent.getChildren?.() ?? []
    if (kids.length === 3 && kids[1] === node) {
      const title = kids[0]
      if ((title.getChildren?.() ?? []).length === 1 && (title.height ?? 99) <= 6) return title
      return undefined
    }
  }
  return undefined
}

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

// How long something took or has been going: 42s, 3m05s, 1h05m.
function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`
}

function age(ms: number, now: number): string {
  const m = Math.max(0, Math.round((now - ms) / 60000))
  if (m < 1) return "now"
  if (m < 60) return `${m}m`
  if (m < 48 * 60) return `${Math.round(m / 60)}h`
  if (m < 60 * 24 * 60) return `${Math.round(m / 1440)}d`
  return `${Math.round(m / 43200)}mo`
}

function ago(ms: number, now: number): string {
  const label = age(ms, now)
  return label === "now" ? label : `${label} ago`
}

function bucket(ms: number, day: number): string {
  if (ms >= day) return "Today"
  if (ms >= day - 86400_000) return "Yesterday"
  if (ms >= day - 6 * 86400_000) return "This week"
  if (ms >= day - 29 * 86400_000) return "This month"
  return "Older"
}

function startOfDay(): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// Refresh a value on a timer; errors become a message instead of a crash.
function poll<T>(read: () => T, ms = REFRESH_MS): (() => { value?: T; error?: string }) & { refresh: () => void } {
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
  return Object.assign(state, { refresh: () => setState(run()) })
}

type Row =
  | { kind: "section"; label: string }
  | { kind: "group"; label: string; dir: string }
  | { kind: "report"; report: ChainReview }
  | { kind: "session"; id: string; project: string; title: string; depth: number; busy: boolean; unread: boolean; iterating: boolean; updated: number }

// Subsessions are hidden unless they wait for your input (a permission or a
// question), or lead to one that does. Roots always show.
function buildRows(sessions: SessionRow[], waiting: Set<string>, reports: ChainReview[]): Row[] {
  const byParent = new Map<string, SessionRow[]>()
  for (const s of sessions) {
    if (s.parentID) {
      const list = byParent.get(s.parentID) ?? []
      list.push(s)
      byParent.set(s.parentID, list)
    }
  }
  const needsYou = (s: SessionRow): boolean => waiting.has(s.id) || (byParent.get(s.id) ?? []).some(needsYou)
  const rows: Row[] = []
  const add = (s: SessionRow, depth: number) => {
    rows.push({ kind: "session", id: s.id, project: s.project, title: s.title ?? (depth ? "Subsession" : "New session"), depth, busy: s.busy, unread: s.unread, iterating: s.iterating, updated: s.updated })
    for (const k of byParent.get(s.id) ?? []) if (needsYou(k)) add(k, depth + 1)
  }
  // Preserve activity order within each section, with prompts taking priority.
  const roots = sessions.filter((s) => !s.parentID)
  const input = roots.filter(needsYou)
  const review = roots.filter((s) => s.unread && !needsYou(s))
  const pinned = new Set([...input, ...review])
  if (input.length) {
    rows.push({ kind: "section", label: `Needs input (${input.length})` })
    for (const s of input) add(s, 0)
  }
  if (review.length || reports.length) {
    rows.push({ kind: "section", label: `To review (${review.length + reports.length})` })
    for (const report of reports) rows.push({ kind: "report", report })
    for (const s of review) add(s, 0)
  }
  if ((pinned.size || reports.length) && pinned.size < roots.length) rows.push({ kind: "section", label: "Recent" })
  for (const s of roots) if (!pinned.has(s)) add(s, 0)
  return rows
}

export default Plugin.define({
  id: "local.workbench",
  setup(context) {
    const ctx: any = context
    const observingSince = Date.now()
    let history: ReturnType<typeof modelHistory> | undefined
    const [historyError, setHistoryError] = createSignal(false)
    try {
      mkdirSync(STATUS_DIR, { recursive: true })
      history = modelHistory(join(STATUS_DIR, "model-versions.sqlite"))
    } catch {
      setHistoryError(true)
    }
    const readUsage = usageReader(REFRESH_MS, history)
    // Share one request across session changes. Only refresh while a sidebar is visible.
    const [codex, setCodex] = createSignal<Meter[]>()
    const [claude, setClaude] = createSignal<{ at: number; meters: Meter[] }>()
    const limitRequests = new AbortController()
    let refreshLimitsAt = 0
    const refreshLimits = () => {
      if (Date.now() < refreshLimitsAt) return
      refreshLimitsAt = Date.now() + 300_000
      void readCodexLimits(limitRequests.signal).then(setCodex, () => setCodex([]))
      try {
        const snapshot = latestClaudeLimits()
        setClaude(snapshot && { at: snapshot.at, meters: claudeMeters(snapshot.windows) })
      } catch { setClaude(undefined) }
    }
    const models = ctx.data.location.model
    const location = ctx.location ?? ctx.data.location.default()
    const catalogReady = models && location ? Promise.resolve(models.sync(location)).catch(() => {}) : undefined
    const stopVersions = ctx.data.on("session.step.started", async ({ data }: any) => {
      if (!location || data.started < observingSince || data.model?.providerID !== "claude-agent") return
      try {
        const { providerID, id } = data.model
        if (!models?.list(location)?.length) await catalogReady
        const version = snapshotModel(providerID, id, models?.list(location) ?? [])
        if (version) history?.record(data.assistantMessageID, id, version)
      } catch {
        setHistoryError(true)
      }
    })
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
      hover: color((t) => t.background?.base?.base, "#1d2126"),
      selected: color((t) => t.background?.element?.base, FALLBACK.selected),
    }
    const currentSession = () => {
      const r = ctx.ui.router.current()
      return r?.type === "session" ? (r.sessionID as string) : undefined
    }
    // The project page: which directory it shows, and how to open it.
    const pageDir = (): string | undefined => {
      const r = ctx.ui.router.current()
      return r?.type === "plugin" && r.name === PAGE ? r.data?.directory : undefined
    }
    // Where Esc goes back to: a plain copy of the route (opencode's own route
    // objects are live store values and don't survive being navigated to).
    const plainRoute = (r: any): any =>
      r?.type === "session" && typeof r.sessionID === "string" ? { type: "session", sessionID: r.sessionID } : { type: "home" }
    const openPage = (name: string, data: Record<string, string>) => {
      const r = ctx.ui.router.current()
      const backTo = r?.type === "plugin" ? r.data?.backTo : r?.type === "session" ? r.sessionID : undefined
      ctx.ui.router.navigate({ type: "plugin", name, data: { ...data, ...(backTo ? { backTo: String(backTo) } : {}) } })
    }
    const openProject = (directory: string) => openPage(PAGE, { directory })
    const tabs = (): any[] => {
      try {
        return ctx.ui.tabs.list() ?? []
      } catch {
        return []
      }
    }

    // Sessions waiting for your input: pending permission requests and
    // questions, from opencode's live store and its server, plus tabs flagged
    // for attention. Not in the database, so it comes from here.
    const [waiting, setWaiting] = createSignal(new Set<string>())
    const titles = new Map<string, string>()
    const idsOf = (res: any): string[] =>
      (res?.data ?? []).map((r: any) => r?.sessionID ?? r?.session_id ?? r?.session?.id).filter(Boolean)
    const refreshWaiting = async () => {
      const ids = new Set<string>()
      const add = (list: unknown) => Array.isArray(list) && list.forEach((id) => typeof id === "string" && ids.add(id))
      try { add(ctx.data.session.permission.sessions()) } catch {}
      try { add(ctx.data.session.form.sessions()) } catch {}
      add(tabs().filter((t) => t.attention).map((t) => t.sessionID))
      for (const call of [() => ctx.client.permission.request.list({}), () => ctx.client.form.list({})]) {
        try { add(idsOf(await call())) } catch {}
      }
      const prev = waiting()
      if (ids.size !== prev.size || [...ids].some((id) => !prev.has(id))) setWaiting(ids)
    }
    refreshWaiting()
    const waitingTimer = setInterval(refreshWaiting, 2000)

    // Review sessions get "<ticket or MR> review · <author>" as their title,
    // decided once from the first message of each session started in the
    // last half hour (see titles.ts).
    const titled = new Set(loadTitled())
    const titling = new Set<string>()
    const retitle = () => {
      let rows: ReturnType<typeof recentRoots> = []
      try {
        rows = recentRoots(Date.now() - 30 * 60_000)
      } catch {
        return
      }
      for (const r of rows) {
        if (titled.has(r.id) || titling.has(r.id)) continue
        let first: string | undefined
        try {
          first = sessionTexts(r.id).messages[0]
        } catch {}
        if (!first) continue
        titling.add(r.id)
        void (async () => {
          try {
            const title = await reviewTitle(first!, r.directory)
            if (title && title !== r.title) await ctx.client.session.update({ sessionID: r.id, title })
          } catch {}
          titled.add(r.id)
          titling.delete(r.id)
          try {
            markTitled(r.id)
          } catch {}
        })()
      }
    }
    retitle()
    const retitleTimer = setInterval(retitle, 3000)

    // List and conversation actions share the same confirmation and cleanup.
    const [hovered, setHovered] = createSignal("")
    const isHovered = createSelector(hovered)
    // Opening on mouse-down makes the same click's release dismiss the dialog.
    // Require a press and release on the same row action, even across a refresh.
    const rowAction = (run: (id: string) => void) => {
      let pressed: string | undefined
      return {
        press(id: string) { pressed = id },
        cancel() { pressed = undefined },
        release(id: string | undefined, e: any) {
          const match = pressed && pressed === id
          pressed = undefined
          if (!id || !match || e.button !== 0) return
          e.stopPropagation()
          run(id)
        },
      }
    }
    type SessionAction = "clean" | "delete" | "review"
    const [acting, setActing] = createSignal(new Map<string, { action: SessionAction; checking: boolean }>())
    const sessionAction = async (id: string | undefined, action: SessionAction, after?: () => void) => {
      if (!id) return
      let locked: string[] = []
      try {
        const ids = action === "review" ? [id] : cleanupFamily(id).map((s) => s.id)
        if (ids.some((sid) => acting().has(sid))) {
          toast("An action is already in progress for this conversation.", "warning")
          return
        }
        locked = ids
        const mark = (checking: boolean) => {
          const pending = new Map(acting())
          for (const sid of locked) pending.set(sid, { action, checking })
          setActing(pending)
        }
        mark(action !== "review")
        if (action === "review") {
          await reviewWithAstra(ctx.client, id)
          toast("Astra sub-review started. Findings will return here.")
        } else {
          await cleanupSession(ctx, id, action === "delete", () => mark(false))
          after?.()
        }
      } catch (e: any) {
        toast(`Session action failed: ${e?.message ?? e}`, "error")
      } finally {
        if (locked.length) {
          const pending = new Map(acting())
          for (const sid of locked) pending.delete(sid)
          setActing(pending)
        }
      }
    }

    // ---- New session, in a worktree unless opted out ------------------------
    // New sessions in a project use a worktree unless the project opted out.
    const [settings, setSettings] = createSignal<Settings>(loadSettings())
    const projectUsesWorktree = (project: string) => settings().projects[project]?.worktree ?? true
    const setProjectUsesWorktree = (project: string, value: boolean) => {
      const next = { ...settings(), projects: { ...settings().projects, [project]: { ...settings().projects[project], worktree: value } } }
      setSettings(next)
      saveSettings(next)
    }
    // nextWorktree overrides the project default for the next new session only.
    const [nextWorktree, setNextWorktree] = createSignal<boolean | undefined>(undefined)
    const currentProject = (): string | undefined => {
      const r = ctx.ui.router.current()
      if (r?.type === "session") return sessionLocation(r.sessionID)?.project
      if (r?.type === "plugin" && r.name === PAGE) return r.data?.directory
      try {
        return lastProject() ?? ctx.data.location.default()?.directory
      } catch {
        return ctx.data.location.default()?.directory
      }
    }
    const worktreeForNext = (project = currentProject()) => nextWorktree() ?? (project ? projectUsesWorktree(project) : true)
    const toast = (message: string, variant?: string) => ctx.ui.toast?.show?.({ message, ...(variant ? { variant } : {}) })
    // Workbench owns review decisions. Opening a tab changes OpenCode's
    // time_viewed, but must never acknowledge a response here.
    const [inbox, saveInbox] = ctx.storage.store("review-inbox", {
      initial: { since: 0, marks: {} } as ReviewInbox,
    })
    const saveError = (e: any) => toast(`Could not save review status: ${e?.message ?? e}`, "error")
    const snapshot = createMemo(() => inbox.since ? JSON.stringify(inbox) : undefined)
    const readReviews = historyReader(pendingReviews)
    const reviews = poll(() => {
      const saved = snapshot()
      if (saved) return readReviews(saved)
      const imported = initialInbox()
      void saveInbox((draft: ReviewInbox) => {
        if (!draft.since) Object.assign(draft, imported)
      }).catch(saveError)
      return readReviews(JSON.stringify(imported))
    })
    createEffect(on(snapshot, reviews.refresh, { defer: true }))
    const stopReviewEvents = ["session.execution.started", "session.execution.succeeded", "session.execution.failed"]
      .map((event) => ctx.data.on(event, ({ data }: any) => {
        if (!ctx.data.session.get(data.sessionID)?.parentID) reviews.refresh()
      }))
    const reviewRows = createMemo(() => reviews().value)
    const toReview = createMemo(() => new Map(
      (reviewRows() ?? []).filter((r) => r.ready).map((r) => [r.id, r.updated] as const),
    ))
    const reviewIDs = createMemo(() => JSON.stringify([...toReview().keys()]))
    const rootSession = () => {
      const id = currentSession()
      if (!id) return
      try {
        return ctx.data.session.root(id) ?? id
      } catch {
        return id
      }
    }
    const setReview = async (id: string, requested: boolean, expected?: number) => {
      try {
        const target = reviewTarget(id)
        if (!target || (expected !== undefined && target.updated !== expected)) {
          reviews.refresh()
          toast("The thread changed. Check its latest response.", "warning")
          return
        }
        await saveInbox((draft: ReviewInbox) => {
          draft.marks[id] = { updated: target.updated, pending: requested }
        })
        toast(requested ? "Marked for review" : "Reviewed")
      } catch (e) {
        saveError(e)
      }
    }
    // Acknowledgement is local to Workbench and scoped to the daemon's full
    // review key (head, base and review request), not just the MR number.
    const [chainState, saveChain] = ctx.storage.store("chain-reviewer", {
      initial: { reviewed: {} as Record<string, string> },
    })
    const retainReports = stableRows<ChainReview>((report) => report.url)
    const chain = poll(() => retainReports(readChainReviews()), 15_000)
    const reports = createMemo(() => chain().value ?? [])
    const reviewed = (report: ChainReview) => chainState.reviewed[report.url] === report.revision
    const outstanding = createMemo(() => reports().filter((report) => !reviewed(report)))
    const onReportPage = () => {
      const r = ctx.ui.router.current()
      return r?.type === "plugin" && r.name === REPORT
    }
    const currentReport = () => {
      if (!onReportPage()) return
      const data = ctx.ui.router.current().data
      return reports().find((report) => report.url === data?.url && report.revision === data?.revision)
    }
    const openReport = ({ url, revision }: ChainReview) => openPage(REPORT, { url, revision })
    const setReportReviewed = async (report: ChainReview, done: boolean) => {
      try {
        await saveChain((draft: { reviewed: Record<string, string> }) => {
          if (done) draft.reviewed[report.url] = report.revision
          else if (draft.reviewed[report.url] === report.revision) delete draft.reviewed[report.url]
        })
        toast(`MR !${report.number} ${done ? "reviewed" : "marked for review"}`)
      } catch (e) {
        saveError(e)
      }
    }
    const chooseReport = async () => {
      chain.refresh()
      if (chain().error) return toast(`Chain Reviewer: ${chain().error}`, "error")
      if (!reports().length) return toast("No completed Chain Reviewer reports.")
      const url = await ctx.ui.dialog.select({
        title: "Chain Reviewer inbox",
        options: reports().map((r) => ({
          title: `${r.project} · ${reportTitle(r)}`, value: r.url,
          description: reviewed(r) ? "Reviewed" : "To review",
        })),
      })
      const report = reports().find((r) => r.url === url)
      if (report) openReport(report)
    }
    const reviewCommandTitle = () => {
      const report = currentReport()
      const queued = report ? !reviewed(report) : toReview().has(rootSession() ?? "")
      return queued ? "Mark reviewed" : "Mark for review"
    }
    const toggleReview = () => {
      const report = currentReport()
      if (report) return void setReportReviewed(report, !reviewed(report))
      const id = rootSession()
      if (!id) return
      const expected = toReview().get(id)
      void setReview(id, expected === undefined, expected)
    }
    const finderError = (err: unknown) => toast(`Cannot open link: ${err instanceof Error ? err.message : err}`, "error")
    const openFolder = (path?: string) => {
      if (path && process.platform === "darwin") void openLocal(path).catch(finderError)
    }
    const stopFinderLinks = installFinderLinks(ctx.renderer, () => {
      const id = currentSession()
      return id ? sessionLocation(id)?.directory : pageDir() ?? ctx.data.location.default()?.directory
    }, finderError)
    let creating = false
    const newSession = async (target?: string) => {
      if (creating) return
      creating = true
      try {
        const start = target ?? currentProject() ?? ctx.data.location.default()?.directory
        const info = await ctx.client.location.get({ location: { directory: start } })
        const project = info?.project?.directory && info.project.directory !== "/" ? info.project.directory : start
        const useWorktree = worktreeForNext(project) && info?.project?.id !== "global"
        let directory = project
        if (useWorktree) {
          if (!info?.project?.id || !project) throw new Error("Cannot determine the worktree project")
          toast("Creating worktree…")
          const wt = await ctx.client.worktree.create({ projectID: info.project.id })
          if (!wt?.directory || resolve(wt.directory) === resolve(project)) throw new Error("No separate worktree returned")
          directory = wt.directory
        }
        const session = await ctx.client.session.create({ location: { directory } })
        setNextWorktree(undefined)
        ctx.ui.router.navigate({ type: "session", sessionID: session.id })
        if (directory !== project) toast(`New session in worktree ${basename(directory)}`)
      } catch (e: any) {
        toast(`Failed to create session: ${e?.message ?? e}`, "error")
      } finally {
        creating = false
      }
    }
    const stopCommands = ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "workbench.session.new",
          title: "New session (worktree unless opted out)",
          group: "Session",
          palette: true,
          bind: "<leader>n",
          run: () => void newSession(),
        },
        {
          id: "workbench.chain-reviewer.inbox",
          title: "Chain Reviewer inbox",
          group: "Session",
          palette: true,
          run: () => void chooseReport(),
        },
        {
          id: "workbench.session.toggle-review",
          title: reviewCommandTitle(),
          group: "Session",
          palette: true,
          enabled: () => !!currentSession() || !!currentReport(),
          bind: "<leader>v",
          run: toggleReview,
        },
      ],
    }))

    // ---- Lizard: blinks one eye, then the other, then sits still -------------
    // Pixel art from frog.ts (generated by opencode/scripts/gen-frog.py), two
    // pixel rows per line: "▀" with the top pixel as text colour and the bottom
    // pixel as background. Cheap: nothing redraws between the few timed events.
    const Lizard = (props: { bg: () => string }) => {
      const [frame, setFrame] = createSignal<FrogFrame>("open")
      const [shift, setShift] = createSignal(0)
      const timers = new Set<ReturnType<typeof setTimeout>>()
      const after = (ms: number, f: () => void) => {
        const t = setTimeout(() => (timers.delete(t), f()), ms)
        timers.add(t)
      }
      const between = (a: number, b: number) => a + Math.random() * (b - a)
      // Blink: the left eye shuts, the right one follows halfway through the
      // left's blink (both shut for a moment), then each opens in the same
      // order; then wait 6–16s.
      const BLINK_MS = 350 // how long each eye stays shut
      const blink = () => {
        setFrame("leftShut")
        after(BLINK_MS / 2, () => setFrame("bothShut"))
        after(BLINK_MS, () => setFrame("rightShut"))
        after(BLINK_MS * 1.5, () => setFrame("open"))
        after(between(6000, 16000), blink)
      }
      // Jitter while still: a one-column twitch every few seconds.
      const jitter = () => {
        if (Math.random() < 0.4) {
          setShift(Math.random() < 0.5 ? -1 : 1)
          after(160, () => setShift(0))
        }
        after(between(2500, 6000), jitter)
      }
      after(between(2000, 5000), blink)
      after(between(1500, 4000), jitter)
      onCleanup(() => timers.forEach(clearTimeout))
      return (
        <box flexDirection="column" alignItems="flex-start" paddingLeft={1 + shift()} paddingTop={1}>
          <For each={frogLines(props.bg())[frame()]}>
            {(runs) => (
              <box flexDirection="row" height={1}>
                <For each={runs}>{(r) => <text fg={r.fg} bg={r.bg}>{r.text}</text>}</For>
              </box>
            )}
          </For>
        </box>
      )
    }

    const ReportRow = (props: { report: ChainReview; width: () => number }) => {
      const report = props.report
      const over = () => isHovered(report.url)
      const check = rowAction(() => void setReportReviewed(report, true))
      let button: any
      const onCheck = (e: any) => over() && e.y === button.y && e.x === button.x
      return (
        <box
          height={2} flexShrink={0} paddingRight={1}
          backgroundColor={over() ? c.hover() : undefined}
          onMouseOver={() => setHovered(report.url)}
          onMouseOut={() => {
            check.cancel()
            if (over()) setHovered("")
          }}
          onMouseDown={(e: any) => {
            if (e.button !== 0) return
            if (onCheck(e)) return check.press(report.revision)
            openReport(report)
          }}
          onMouseUp={(e: any) => check.release(onCheck(e) ? report.revision : undefined, e)}
        >
          <box height={1} flexDirection="row">
            <text flexGrow={1} fg={c.accent()} wrapMode="none" truncate>
              {" ◆ " + reportTitle(report)}
            </text>
            <text ref={(el: any) => (button = el)} width={1} flexShrink={0} fg={c.accent()} selectable={false}>{over() ? "✓" : " "}</text>
          </box>
          <box height={1} flexDirection="row">
            <text flexGrow={1} fg={c.muted()} wrapMode="none" truncate>{"     " + report.project}</text>
            <Show when={props.width() >= 30}>
              <text flexShrink={0} fg={c.faint()}>{" " + report.revision.slice(0, 8)}</text>
            </Show>
          </box>
        </box>
      )
    }

    // ---- Session tree (left panel, also drawn on the project page) ----------
    const SessionTree = (props: { width: () => number; height: () => number }) => {
      const width = props.width
      const [projects, setProjects] = createSignal(!!pageDir())
      const readRecent = historyReader(sessionTree)
      let recent: { sessions: SessionRow[]; reports: ChainReview[]; rows: Row[] } | undefined
      let directoryRows: Row[] = []
      let refreshDirectoryAt = 0
      const retain = stableRows<Row>((row) => {
        if (row.kind === "session") return row.id
        if (row.kind === "report") return row.report.url
        return row.kind === "group" ? row.dir : row.label
      })
      const [now, setNow] = createSignal(Date.now(), { equals: (a, b) => Math.abs(a - b) < 60_000 })
      const tree = poll((): Row[] => {
        setNow(Date.now())
        if (projects()) {
          // Refresh on entry, then less often than the live session statuses.
          if (Date.now() < refreshDirectoryAt) return directoryRows
          const dirs = sessionProjects()
            .map((dir) => ({ kind: "group" as const, dir, label: basename(dir) || dir }))
            .sort((a, b) => a.label.localeCompare(b.label) || a.dir.localeCompare(b.dir))
          directoryRows = retain(dirs)
          refreshDirectoryAt = Date.now() + PROJECT_REFRESH_MS
          return directoryRows
        }
        const sessions = readRecent(ROOT_LIMIT, rootSession() ?? "", waiting(), reviewIDs())
        const reports = outstanding()
        if (recent?.sessions === sessions && recent.reports === reports) return recent.rows
        for (const s of sessions) if (s.title) titles.set(s.id, s.title)
        recent = { sessions, reports, rows: retain(buildRows(sessions, waiting(), reports)) }
        return recent.rows
      })
      createEffect(on([reviewIDs, outstanding], tree.refresh, { defer: true }))
      let scroller: any
      const showProjects = (next: boolean) => {
        if (projects() === next) return
        refreshDirectoryAt = 0
        setProjects(next)
        tree.refresh()
        if (scroller) scroller.scrollTop = 0
      }
      // The project a new session would go to right now (see currentProject).
      const target = createMemo(() => currentProject())
      const historyLabel = () => {
        if (projects()) return width() >= 18 ? "‹ Recent" : "Recent"
        return width() >= 20 && tree().value?.[0]?.kind === "section" ? "Sessions" : "Recent"
      }
      return (
        <box flexDirection="column" height={Math.max(2, props.height())}>
          <box flexDirection="row" height={1} justifyContent="space-between">
            <text fg={projects() ? c.accent() : c.text()} attributes={projects() ? 0 : 1} onMouseDown={() => showProjects(false)}>
              {historyLabel()}
            </text>
            <text fg={projects() ? c.text() : c.accent()} attributes={projects() ? 1 : 0} onMouseDown={() => showProjects(true)}>
              {!projects() && width() >= 18 ? "Projects ›" : "Projects"}
            </text>
          </box>
          <Show when={tree().error || reviews().error}>
            <text fg={c.attention()}>{cut("db: " + (tree().error || reviews().error), width() - 2)}</text>
          </Show>
          <Show when={chain().error}>
            <text fg={c.attention()} onMouseUp={chooseReport}>Chain Reviewer unavailable</text>
          </Show>
          <scrollbox ref={(el: any) => (scroller = el)} flexGrow={1}>
          <For each={tree().value ?? []}>
            {(row) => {
              if (row.kind === "section") return <text fg={c.text()} attributes={1}>{cut(row.label, width() - 2)}</text>
              if (row.kind === "report") return <ReportRow report={row.report} width={width} />
              if (row.kind === "group") {
                const active = () => pageDir() === row.dir
                // Where ⌘N goes: this group's name is bright and bold.
                const isTarget = () => target() === row.dir
                // "+" at the right end starts a session in this project; the
                // click lands on the row, so it checks the x position.
                let groupEl: any
                const plusAt = () => groupEl.x + groupEl.width - 1
                return (
                  <box
                    ref={(el: any) => (groupEl = el)}
                    height={1}
                    flexDirection="row"
                    onMouseOver={() => setHovered("group:" + row.dir)}
                    onMouseOut={() => hovered() === "group:" + row.dir && setHovered("")}
                    onMouseDown={(e: any) => {
                      if (typeof e?.x === "number" && e.x >= plusAt() - 1) void newSession(row.dir)
                      else openProject(row.dir)
                    }}
                  >
                    <text flexGrow={1} wrapMode="none" truncate fg={active() || isTarget() ? c.text() : c.accent()} attributes={active() || isTarget() ? 1 : 0}>
                      {(active() ? "▸ " : "  ") + row.label}
                    </text>
                    <text flexShrink={0} fg={isHovered("group:" + row.dir) ? c.text() : c.faint()}>+</text>
                  </box>
                )
              }
              const indent = "  ".repeat(row.depth)
              const current = () => row.id === currentSession()
              const needsInput = () => waiting().has(row.id)
              const mark = () => {
                if (needsInput()) return "! "
                if (row.unread) return "◆ "
                if (row.iterating) return "◷ "
                if (row.busy) return "● "
                return row.depth ? "└ " : "  "
              }
              const fg = () => {
                if (needsInput()) return c.attention()
                if (row.unread) return c.accent()
                if (row.busy || row.iterating) return c.busy()
                return c.text()
              }
              const overRow = () => isHovered("tree:" + row.id)
              const [overProject, setOverProject] = createSignal(false)
              const bar = () => current() ? "▌" : " "
              // opentui delivers the click to the row, not to the button
              // inside it, so the row checks whether it landed on the button.
              let actionEl: any
              let projectEl: any
              const project = basename(row.project) || row.project
              // Reserve space for the row action so hover never shifts a title.
              const title = createMemo(() => threadTitle(row.title, width() - 7 - indent.length))
              const elapsed = createMemo(() => age(row.updated, now()))
              const action = rowAction((id) => {
                if (row.unread) void setReview(id, false, row.updated)
                else void sessionAction(id, "delete", tree.refresh)
              })
              const onAction = (e: any) => overRow() && e.y === actionEl.y && e.x === actionEl.x
              const onProject = (e: any) => e.y === projectEl.y && e.x >= projectEl.x && e.x < projectEl.x + projectEl.width
              return (
                <box
                  height={2}
                  paddingRight={1}
                  flexShrink={0}
                  flexDirection="column"
                  backgroundColor={current() ? c.selected() : overRow() ? c.hover() : undefined}
                  onMouseOver={(e: any) => {
                    setHovered("tree:" + row.id)
                    setOverProject(onProject(e))
                  }}
                  onMouseMove={(e: any) => setOverProject(onProject(e))}
                  onMouseOut={() => {
                    action.cancel()
                    setOverProject(false)
                    if (hovered() === "tree:" + row.id) setHovered("")
                  }}
                  onMouseDown={(e: any) => {
                    if (!row.id || e.button !== 0) return
                    if (onAction(e)) return action.press(row.id)
                    if (onProject(e)) return openProject(row.project)
                    ctx.ui.router.navigate({ type: "session", sessionID: row.id })
                  }}
                  onMouseUp={(e: any) => action.release(onAction(e) ? row.id : undefined, e)}
                >
                  <box flexDirection="row" height={1} overflow="hidden">
                    <text width={1} flexShrink={0} fg={c.accent()}>{bar()}</text>
                    <text flexShrink={0} fg={fg()}>{indent + mark()}</text>
                    <text flexGrow={1} fg={fg()} attributes={current() ? 1 : 0} wrapMode="none" truncate>
                      {title()}
                    </text>
                    <text ref={(el: any) => (actionEl = el)} width={1} flexShrink={0} selectable={false} fg={row.unread ? c.accent() : c.attention()}>
                      {overRow() ? (row.unread ? "✓" : "×") : " "}
                    </text>
                  </box>
                  <box flexDirection="row" height={1} overflow="hidden">
                    <text flexShrink={0} fg={c.accent()}>{bar() + indent + "    "}</text>
                    <text ref={(el: any) => (projectEl = el)} wrapMode="none" truncate fg={overProject() ? c.accent() : c.muted()} attributes={overProject() ? 8 : 0}>
                      {project}
                    </text>
                    <box flexGrow={1} />
                    <text flexShrink={0} fg={c.faint()}>{" " + elapsed()}</text>
                  </box>
                </box>
              )
            }}
          </For>
          </scrollbox>
        </box>
      )
    }

    // The app slot sits beside the session pane. Reserve a row in that pane
    // so the header never covers the first message or spans either sidebar.
    const SessionHeader = (props: { id: string; width: number }) => {
      const repo = createMemo(() => {
        try {
          const project = sessionLocation(props.id)?.project
          return project && basename(project)
        } catch {
          return undefined
        }
      })
      const title = () => ctx.data.session.get(props.id)?.title || "New session"
      const parent = () => ctx.data.session.get(props.id)?.parentID
      const deadline = poll(() => iterationUntil(props.id))
      return (
        <box height={1} width={props.width} paddingX={2} flexDirection="row" backgroundColor={c.selected()} overflow="hidden">
          <Show when={parent()}>
            {(id) => <text fg={c.accent()} flexShrink={0} onMouseUp={() => ctx.ui.router.navigate({ type: "session", sessionID: id() })}>← Parent  ·  </text>}
          </Show>
          <Show when={deadline().value}>
            {(until) => <text fg={c.busy()} flexShrink={0}>{`◷ until ${new Date(until()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}  ·  `}</text>}
          </Show>
          <Show when={repo()}>
            <text fg={c.accent()} attributes={1} flexShrink={0}>{repo()}</text>
            <text fg={c.faint()}>{"  ·  "}</text>
          </Show>
          <text flexGrow={1} fg={c.text()} wrapMode="none" truncate>{title()}</text>
          <Show when={props.width >= 48 && !parent()}>
            <text flexShrink={0} fg={toReview().has(props.id) ? c.accent() : c.muted()} onMouseUp={(e: any) => e.button === 0 && toggleReview()}>
              {toReview().has(props.id) ? "  ✓ Reviewed" : "  Mark for review"}
            </text>
          </Show>
        </box>
      )
    }

    // ---- Left panel and session header --------------------------------------
    ctx.ui.slot({
      append: "app",
      render: () => {
        // opencode re-creates this slot on every navigation. Start from the last
        // measured position so the panel doesn't vanish for a frame, and only
        // hide it once the tab column has really gone (e.g. the home screen).
        const [box, setBox] = createSignal(lastBox)
        const [header, setHeader] = createSignal<{ left: number; top: number; width: number }>()
        let pane: any
        let anchor: any
        let zeroSince = 0
        const measure = () => {
          if (!anchor) return
          const next = { x: anchor.x ?? 0, y: anchor.y ?? 0 }
          const session = currentSession() && anchor.parent?.findDescendantById?.("session-pane")
          if (session !== pane) {
            if (pane) pane.paddingTop = 0
            pane = session
            if (pane) pane.paddingTop = 1
          }
          if (pane?.width) {
            const left = pane.x - next.x
            const top = pane.y - next.y
            const prev = header()
            if (prev?.left !== left || prev.top !== top || prev.width !== pane.width)
              setHeader({ left, top, width: pane.width })
          } else if (header()) setHeader(undefined)
          if (next.x === 0 && box().x > 0) {
            zeroSince ||= Date.now()
            if (Date.now() - zeroSince < 400) return
          } else zeroSince = 0
          if (next.x !== box().x || next.y !== box().y) setBox((lastBox = next))
        }
        const measureTimer = setInterval(measure, 100)
        onCleanup(() => {
          clearInterval(measureTimer)
          if (pane) pane.paddingTop = 0
        })
        const width = () => Math.max(0, box().x - 1)
        const height = () => Math.max(1, (ctx.renderer?.height ?? 40) - 1)
        return (
          <box position="absolute" left={0} top={0} width={1} height={1} ref={(el: any) => { anchor = el; setTimeout(measure, 0) }}>
            <Show when={currentSession() && header()}>
              {(bar) => (
                <box position="absolute" left={bar().left} top={bar().top} height={1} width={bar().width}>
                  <SessionHeader id={currentSession()!} width={bar().width} />
                </box>
              )}
            </Show>
            <Show when={width() >= 16 && !pageDir() && !onReportPage()}>
              <box
                position="absolute"
                left={-box().x}
                top={-box().y}
                width={width()}
                height={height()}
                backgroundColor={c.bg()}
                zIndex={50}
                paddingLeft={1}
                flexDirection="column"
              >
                <SessionTree width={width} height={() => height() - (height() >= 24 ? FROG_HEIGHT : 0)} />
                <box flexGrow={1} />
                <Show when={height() >= 24}>
                  <Lizard bg={c.bg} />
                </Show>
              </box>
            </Show>
          </box>
        )
      },
    })

    const stopReport = ctx.ui.router.register({
      name: REPORT,
      render: (props: { data?: { backTo?: string } }) => {
        const back = () => {
          const id = props.data?.backTo
          ctx.ui.router.navigate(plainRoute(id ? { type: "session", sessionID: id } : undefined))
        }
        useKeyboard((key: any) => {
          if (key.name === "escape") back()
        })
        return (
          <box width="100%" height="100%" flexDirection="column" paddingX={2}>
            <box height={1} flexDirection="row" columnGap={3}>
              <text fg={c.accent()} onMouseUp={back}>← Back</text>
              <text fg={c.text()} attributes={1}>Chain Reviewer</text>
            </box>
            <Show when={currentReport()} fallback={<text fg={c.muted()}>{chain().error ?? "This revision is no longer in the review inbox."}</text>}>
              {(report) => (
                <>
                  <box flexDirection="row" flexWrap="wrap" columnGap={3} marginTop={1}>
                    <text fg={c.text()} attributes={1}>{`${report().project} · ${reportTitle(report())}`}</text>
                    <text fg={c.muted()}>{report().revision.slice(0, 8)}</text>
                    <text fg={c.accent()} onMouseUp={() => openUrl(report().url)}>Open in GitLab ↗</text>
                    <text fg={c.accent()} onMouseUp={toggleReview}>{reviewed(report()) ? "Mark for review" : "✓ Reviewed"}</text>
                  </box>
                  <scrollbox flexGrow={1} focused>
                    <For each={report().findings} fallback={<text fg={c.muted()}>No findings retained.</text>}>
                      {(finding, i) => (
                        <box flexDirection="column" marginTop={1} flexShrink={0}>
                          <text fg={finding.severity === "critical" ? c.attention() : c.accent()} attributes={1}>
                            {`${i() + 1}. ${finding.severity} — ${finding.claim}`}
                          </text>
                          <text fg={c.muted()}>{finding.location}</text>
                          <text fg={c.text()} marginTop={1}>{finding.scenario}</text>
                          <text fg={c.text()} marginTop={1}>{finding.reason}</text>
                        </box>
                      )}
                    </For>
                  </scrollbox>
                  <text fg={c.faint()}>Esc back · Ctrl+X V toggle reviewed</text>
                </>
              )}
            </Show>
          </box>
        )
      },
    })

    // ---- Project page: every session in one project -------------------------
    const stopRoute = ctx.ui.router.register({
      name: PAGE,
      render: (props: { data?: { directory?: string; backTo?: string } }) => {
        const directory = () => props.data?.directory ?? ""
        const screenW = () => ctx.renderer?.width ?? 120
        const screenH = () => ctx.renderer?.height ?? 40
        // The session pane disappears on this route; keep its last measured width.
        const sidebarWidth = lastBox.x > 16 ? lastBox.x - 1 : 33
        const leftW = () => sidebarWidth
        const midW = () => Math.max(20, screenW() - leftW() - 4)
        const retain = stableRows<ReturnType<typeof projectSessions>[number]>((s) => s.id)
        const readProject = historyReader(projectSessions)
        const list = poll(() => ({
          rows: retain(readProject(directory(), reviewIDs())),
          minute: Math.floor(Date.now() / 60_000),
          day: startOfDay(),
        }))
        createEffect(on(reviewIDs, list.refresh, { defer: true }))
        const sessions = createMemo(() => list().value?.rows ?? [])
        const minute = createMemo(() => list().value?.minute ?? 0)
        const day = createMemo(() => list().value?.day ?? startOfDay())
        type Entry = { kind: "bucket"; label: string } | { kind: "session"; index: number }
        const keepEntries = stableRows<Entry>((e) => e.kind === "bucket" ? e.label : String(e.index))
        const layout = createMemo(() => {
          const out: Entry[] = []
          const lines: number[] = []
          const indices = new Map<string, number>()
          let last = ""
          sessions().forEach((s, index) => {
            const b = bucket(s.updated, day())
            if (b !== last) out.push({ kind: "bucket", label: b }), (last = b)
            lines.push(out.length)
            indices.set(s.id, index)
            out.push({ kind: "session", index })
          })
          return { entries: keepEntries(out), lines, indices }
        })
        // Reading the initial list in the route's render scope subscribes the
        // whole route to reorders and resets the keyboard selection.
        const [selectedID, selectID] = createSignal(untrack(sessions)[0]?.id ?? "")
        const sel = createMemo(() => layout().indices.get(selectedID()) ?? 0)
        const isSelected = createSelector(sel)
        let scroller: any
        const keepInView = (index: number) => {
          const line = layout().lines[index]
          if (!scroller || line === undefined) return
          try {
            const top = scroller.scrollTop ?? 0
            const view = scroller.viewport?.height ?? 10
            if (line - 1 < top) scroller.scrollTop = Math.max(0, line - 1)
            else if (line >= top + view) scroller.scrollTop = line - view + 1
          } catch {}
        }
        const move = (to: number) => {
          const n = sessions().length
          if (!n) return
          const next = Math.max(0, Math.min(n - 1, to))
          selectID(sessions()[next].id)
          keepInView(next)
        }
        const open = (index: number) => {
          const s = sessions()[index]
          if (s) ctx.ui.router.navigate({ type: "session", sessionID: s.id })
        }
        const back = () => {
          const id = props.data?.backTo
          ctx.ui.router.navigate(plainRoute(id ? { type: "session", sessionID: id } : undefined))
        }
        useKeyboard((key: any) => {
          const name = key?.name
          if (name === "escape") back()
          else if (name === "down" || name === "j") move(sel() + 1)
          else if (name === "up" || name === "k") move(sel() - 1)
          else if (name === "pagedown") move(sel() + 10)
          else if (name === "pageup") move(sel() - 10)
          else if (name === "end" || (name === "g" && key?.shift)) move(sessions().length - 1)
          else if (name === "home" || name === "g") move(0)
          else if (name === "return" || name === "enter") open(sel())
        })
        const info = (s: { children: number; workers: number; updated: number }) =>
          (s.workers ? `● ${s.workers}` : s.children ? `${s.children} sub` : "").padStart(7) + "  " + ago(s.updated, minute() * 60_000).padStart(8)
        return (
          <box flexDirection="row" width={screenW()} height={screenH()}>
            <box width={leftW()} height={screenH()} backgroundColor={c.bg()} paddingLeft={1} flexDirection="column">
              <SessionTree width={leftW} height={() => screenH() - (screenH() >= 24 ? FROG_HEIGHT : 0)} />
              <box flexGrow={1} />
              <Show when={screenH() >= 24}>
                <Lizard bg={c.bg} />
              </Show>
            </box>
            <box flexDirection="column" flexGrow={1} paddingLeft={2} paddingRight={1}>
              <text fg={c.text()} attributes={1}>{cut(basename(directory()) || directory(), midW())}</text>
              <text fg={c.faint()} onMouseUp={() => openFolder(directory())}>
                {cut(`${directory().replace(homedir(), "~")} · ${sessions().length} sessions`, midW())}
              </text>
              <box height={1} onMouseDown={() => setProjectUsesWorktree(directory(), !projectUsesWorktree(directory()))}>
                <text fg={c.muted()}>
                  {cut(`${projectUsesWorktree(directory()) ? "[x]" : "[ ]"} New sessions start in a worktree (click to change)`, midW())}
                </text>
              </box>
              <Show when={list().error}>
                <text fg={c.attention()}>{cut("db: " + list().error, midW())}</text>
              </Show>
              <text> </text>
              <scrollbox ref={(el: any) => (scroller = el)} flexGrow={1} focused>
                <For each={layout().entries}>
                  {(entry) => {
                    if (entry.kind === "bucket") return <text fg={c.accent()}>{entry.label}</text>
                    const s = createMemo(() => sessions()[entry.index])
                    const selected = () => isSelected(entry.index)
                    const button = () => (isHovered("page:" + s()?.id) ? "× " : "")
                    const needsInput = () => waiting().has(s()?.id)
                    const mark = () => (needsInput() ? "! " : s()?.unread ? "◆ " : s()?.iterating ? "◷ " : s()?.busy ? "● " : s() && s()!.directory !== directory() ? "⎇ " : "  ")
                    const fg = () => (needsInput() ? c.attention() : s()?.busy ? c.busy() : s()?.unread ? c.accent() : selected() ? c.text() : c.muted())
                    const tag = createMemo(() => modelTag(s()?.modelID, s()?.providerID))
                    let rowEl: any
                    const del = rowAction((id) => void sessionAction(id, "delete", list.refresh))
                    const onDelete = (e: any) => button() && e.x >= rowEl.x && e.x < rowEl.x + button().length
                    return (
                      <box
                        ref={(el: any) => (rowEl = el)}
                        height={1}
                        flexDirection="row"
                        backgroundColor={selected() ? c.selected() : undefined}
                        onMouseOver={() => { setHovered("page:" + s()?.id); selectID(s()?.id) }}
                        onMouseOut={() => {
                          del.cancel()
                          if (hovered() === "page:" + s()?.id) setHovered("")
                        }}
                        onMouseDown={(e: any) => {
                          const row = s()
                          if (!row || e.button !== 0) return
                          if (onDelete(e)) return del.press(row.id)
                          open(entry.index)
                        }}
                        onMouseUp={(e: any) => del.release(onDelete(e) ? s()?.id : undefined, e)}
                      >
                        <text width={2} selectable={false} fg={button() ? c.attention() : fg()}>{button() || mark()}</text>
                        <text fg={tag() ? (PROVIDER_COLOR[tag()!.provider] ?? OTHER_PROVIDER) : c.faint()}>
                          {(tag()?.tag ?? "").padEnd(3) + " "}
                        </text>
                        <text fg={fg()} attributes={selected() ? 1 : 0}>
                          {cut(s()?.title ?? "New session", midW() - 6 - (button() ? button().length - 2 : 0) - 18).padEnd(
                            Math.max(0, midW() - 6 - (button() ? button().length - 2 : 0) - 18),
                          )}
                        </text>
                        <text fg={c.faint()}>{s() ? info(s()!) : ""}</text>
                      </box>
                    )
                  }}
                </For>
              </scrollbox>
              <text fg={c.faint()}>{cut("↑↓ select · enter open · esc back · hover × to delete", midW())}</text>
            </box>
          </box>
        )
      },
    })

    // ---- Right panel: links, worktree, usage ----------------------------------
    type Links = { root: string; ticket?: string; review?: Review; branch?: string; remote?: Remote }
    // Clickable line: label, text, and "↗"; brighter on hover.
    const LinkLine = (props: { label: string; text: string; onClick: () => void; fg?: string }) => {
      const [hover, setHover] = createSignal(false)
      return (
        <box flexDirection="row" height={1} onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)} onMouseUp={() => props.onClick()}>
          <text fg={c.faint()}>{props.label.padEnd(7)}</text>
          <text fg={hover() ? c.text() : props.fg ?? c.muted()}>{cut(props.text, PANEL_TEXT - 7)}</text>
        </box>
      )
    }
    const workerMark = (s: Subagent): string => {
      if (waiting().has(s.id)) return "!"
      if (s.busy) return "●"
      if (s.outcome === "failed") return "✗"
      if (s.outcome === "interrupted") return "■"
      return s.outcome === "succeeded" ? "✓" : "·"
    }
    // One subagent: its state mark, title and how long it ran or has run so
    // far. Click to open it.
    const SubagentLine = (props: { s: Subagent; now: number; viewing: boolean }) => {
      const [hover, setHover] = createSignal(false)
      const needsYou = () => waiting().has(props.s.id)
      const time = () =>
        props.s.busy || needsYou() ? elapsed(props.now - props.s.busySince) : elapsed((props.s.idleAt || props.s.created) - props.s.created)
      const name = () => {
        const t = props.s.title ?? "Subagent"
        return props.s.agent && props.s.agent !== "general" ? `${props.s.agent}: ${t}` : t
      }
      const indent = () => "  ".repeat(Math.max(0, props.s.depth - 1))
      const fg = () =>
        needsYou() || (!props.s.busy && props.s.outcome === "failed")
          ? c.attention()
          : props.s.busy
            ? c.busy()
            : hover() || props.viewing
              ? c.text()
              : c.faint()
      return (
        <box
          flexDirection="row"
          height={1}
          onMouseOver={() => setHover(true)}
          onMouseOut={() => setHover(false)}
          onMouseUp={() => ctx.ui.router.navigate({ type: "session", sessionID: props.s.id })}
        >
          <text fg={fg()} attributes={props.viewing ? 1 : 0}>
            {(() => {
              const head = indent() + workerMark(props.s) + " "
              const room = PANEL_TEXT - head.length - time().length - 1
              return head + cut(name(), room).padEnd(room) + " " + time()
            })()}
          </text>
        </box>
      )
    }
    // Keep the sidebar compact even for large builds. The picker has every row.
    const SUBAGENT_ROWS = 6

    ctx.ui.slot({
      append: "sidebar.content",
      render: (input: { sessionID: string }) => {
        // Hide opencode's session title above the panel's sections, and
        // keep the panel narrow.
        const hideTitle = (el: any) => {
          const title = sidebarTitleBox(el)
          if (title && title.visible !== false) title.visible = false
          narrowSidebar(el)
        }
        let self: any
        const titleTimer = setInterval(() => self && hideTitle(self), 250)
        onCleanup(() => clearInterval(titleTimer))
        const root = () => {
          try {
            return ctx.data.session.root(input.sessionID) ?? input.sessionID
          } catch {
            return input.sessionID
          }
        }
        refreshLimits()
        const [limitsNow, setLimitsNow] = createSignal(Date.now())
        const limitTimer = setInterval(() => {
          setLimitsNow(Date.now())
          refreshLimits()
        }, 30_000)
        onCleanup(() => clearInterval(limitTimer))
        const stats = poll(() => ({
          tree: usageOfTree(root()),
          ...readUsage(startOfDay()),
        }))
        // Ticket and MR/PR/branch links, looked up in the background.
        const [links, setLinks] = createSignal<Links>({ root: "" })
        const loadLinks = async () => {
          const id = root()
          try {
            const loc = sessionLocation(id)
            if (!loc) return
            const texts = sessionTexts(id)
            const g = await gitInfo(loc.directory)
            let review = g.review
            const named = reviewNumber(g.remote, texts.title, ...texts.messages)
            if (!review && named && g.remote) review = await reviewByNumber(loc.directory, g.remote, named)
            const ticket = linearTicket(g.branch, review?.title, texts.title, ...texts.messages)
            if (root() === id) setLinks({ root: id, ticket, review, branch: g.branch, remote: g.remote })
          } catch {}
        }
        void loadLinks()
        const linksTimer = setInterval(() => void loadLinks(), 30_000)
        onCleanup(() => clearInterval(linksTimer))
        const L = () => (links().root === root() ? links() : { root: "" } as Links)
        const reviewText = (r: Review) =>
          `${r.kind === "mr" ? "!" : "#"}${r.number}${r.draft ? " draft" : ""}${r.state && r.state !== "opened" && r.state !== "open" ? " " + r.state : ""} ↗`
        const showBranch = () => {
          const b = L().branch
          return b && L().remote && !["main", "master", "develop", "dev", "trunk"].includes(b) ? b : undefined
        }
        const line = (label: string, u: Pick<Usage, "input" | "output" | "cost"> | undefined, extra = "") =>
          u ? `${label.padEnd(8)}${fmt(u.input + u.output).padStart(5)}${u.cost > 0 ? `  $${u.cost.toFixed(2)}` : ""}${extra}` : label
        const retainSubs = stableRows<Subagent>((s) => s.id)
        const subs = poll(() => retainSubs(subagents(root())), 2000)
        const workers = createMemo(() => subs().value ?? [])
        const [now, setNow] = createSignal(Date.now())
        const live = (meters?: Meter[]) => meters?.filter((m) => m.reset > limitsNow()) ?? []
        const limitRows = (provider: string, meters: () => Meter[] | undefined) => (
          <For each={live(meters())} fallback={<text fg={c.faint()}>{provider + (meters() ? " unavailable" : " loading…")}</text>}>
            {(m) => <text fg={m.left <= 10 ? c.attention() : m.left <= 25 ? c.busy() : c.muted()}>{limitLine(provider, m)}</text>}
          </For>
        )
        const clock = setInterval(() => (subs().value ?? []).some((x) => x.busy || waiting().has(x.id)) && setNow(Date.now()), 1000)
        onCleanup(() => clearInterval(clock))
        const shownSubs = createMemo(() => {
          const all = workers()
          const groups = Map.groupBy(all, workerMark)
          const order = ["!", "●", "✗", "✓", "■", "·"]
          const sorted = order.flatMap((mark) => {
            const rows = groups.get(mark) ?? []
            return mark === "!" || mark === "●" ? rows : rows.sort((a, b) => b.idleAt - a.idleAt)
          })
          const summary = order.filter((m) => groups.has(m)).map((m) => `${m}${groups.get(m)!.length}`).join("  ")
          return { sorted, summary, rows: sorted.slice(0, SUBAGENT_ROWS) }
        })
        const chooseSub = async () => {
          const sessionID = await ctx.ui.dialog.select({
            title: "Subagents",
            options: shownSubs().sorted.map((s) => ({
              title: `${workerMark(s)} ${s.title || "Subagent"}`,
              value: s.id,
              description: s.id === input.sessionID ? "Current" : s.agent,
            })),
          })
          if (sessionID) ctx.ui.router.navigate({ type: "session", sessionID })
        }
        const here = poll(() => sessionLocation(root()))
        const project = () => here().value?.project
        const inWorktree = () => here().value && here().value!.directory !== here().value!.project
        const next = () => worktreeForNext(project())
        const overridden = () => nextWorktree() !== undefined && project() && nextWorktree() !== projectUsesWorktree(project()!)
        return (
          <box flexDirection="column" ref={(el: any) => { self = el; setTimeout(() => hideTitle(el), 0) }}>
            <Show when={L().ticket || L().review || showBranch() || L().remote}>
              <text fg={c.text()} attributes={1}>
                Session
              </text>
              <Show when={L().ticket}>
                <LinkLine label="Linear" text={L().ticket + " ↗"} onClick={() => openUrl(linearUrl(L().ticket!))} />
              </Show>
              <Show when={L().review}>
                <LinkLine label={L().review!.kind === "mr" ? "MR" : "PR"} text={reviewText(L().review!)} onClick={() => openUrl(L().review!.url)} />
              </Show>
              <Show when={showBranch()}>
                <LinkLine label="Branch" text={showBranch()! + " ↗"} onClick={() => openUrl(branchUrl(L().remote!, showBranch()!))} />
              </Show>
              <Show when={!L().review && !showBranch() && L().remote}>
                <LinkLine label="Repo" text={L().remote!.path.split("/").pop() + " ↗"} onClick={() => openUrl(L().remote!.web)} />
              </Show>
              <text> </text>
            </Show>
            <Show when={shownSubs().rows.length > 0}>
              <box flexDirection="row" height={1} onMouseUp={() => void chooseSub()}>
                <text fg={c.text()} attributes={1}>
                  Subagents
                </text>
                <text fg={c.muted()}>{"  " + cut(shownSubs().summary, PANEL_TEXT - "Subagents  ".length)}</text>
              </box>
              <For each={shownSubs().rows}>
                {(x) => <SubagentLine s={x} now={now()} viewing={x.id === input.sessionID} />}
              </For>
              <Show when={shownSubs().sorted.length > SUBAGENT_ROWS}>
                <text fg={c.accent()} onMouseUp={() => void chooseSub()}>{`  View all ${shownSubs().sorted.length} subagents →`}</text>
              </Show>
              <text> </text>
            </Show>
            <text fg={c.text()} attributes={1}>
              Worktree
            </text>
            <text fg={c.muted()} onMouseUp={() => openFolder(here().value?.directory)}>
              {cut("This session  " + (inWorktree() ? "⎇ " + basename(here().value!.directory) : "main checkout"), PANEL_TEXT)}
            </text>
            <text fg={c.muted()}>{cut("New session → " + (project() ? basename(project()!) : "?"), PANEL_TEXT)}</text>
            <box height={1} onMouseDown={() => setNextWorktree(!next())}>
              <text fg={overridden() ? c.busy() : c.muted()}>
                {`  ${next() ? "[x]" : "[ ]"} in a worktree${overridden() ? "  (once)" : ""}`}
              </text>
            </box>
            <text> </text>
            <text fg={c.text()} attributes={1}>
              Usage
            </text>
            <Show when={stats().error}>
              <text fg={c.attention()}>{"db: " + stats().error}</text>
            </Show>
            <Show when={historyError()}>
              <text fg={c.attention()}>Could not save model history</text>
            </Show>
            <Show when={stats().value}>
              {(s) => (
                <box flexDirection="column">
                  <text fg={c.muted()}>{line("Session", s().tree, s().tree.children > 0 ? `  +${s().tree.children} sub` : "")}</text>
                  <text fg={c.faint()}>{`  in ${fmt(s().tree.input)} out ${fmt(s().tree.output)} cache ${fmt(s().tree.cacheRead)}`}</text>
                  <text fg={c.muted()}>{line("Today", s().today, `  ${s().today.sessions} ses`)}</text>
                  <text fg={c.muted()}>{line("7 days", s().week, `  ${s().week.sessions} ses`)}</text>
                  <For each={s().models}>
                    {(m) => <text fg={c.faint()}>{`  ${cut(usageLabel(m.model), 18).padEnd(18)} ${fmt(m.tokens)}`}</text>}
                  </For>
                </box>
              )}
            </Show>
            <text> </text>
            <text fg={c.text()} attributes={1}>Account limits</text>
            <text fg={c.faint()}>{"            Left  Resets"}</text>
            {limitRows("Codex", codex)}
            {limitRows("Claude", () => claude()?.meters ?? [])}
            <Show when={claude() && live(claude()?.meters).length}>
              <text fg={c.faint()}>{"Claude updated " + ago(claude()!.at, limitsNow())}</text>
            </Show>
          </box>
        )
      },
    })

    // ---- Conversation actions above the prompt -----------------------------
    ctx.ui.slot({
      append: "session.composer.top",
      render: () => {
        const [hover, setHover] = createSignal(false)
        const pending = () => acting().get(currentSession() ?? "")
        return (
          <box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={2}>
            <For each={["review", "clean", "delete"] as const}>
              {(action) => {
                const [over, setOver] = createSignal(false)
                const label = { review: "Astra sub-review", clean: "Clean up", delete: "Delete session" }[action]
                const progress = { review: "Starting…", clean: "Cleaning", delete: "Deleting…" }[action]
                const active = () => pending()?.action === action
                const caption = () => active() ? (pending()?.checking ? "Checking" : progress).padEnd(label.length) : label
                const fill = () => over() ? c.selected() : c.bg()
                const width = label.length + 4
                // Quarter blocks add a thin edge while leaving the rest of each row clear.
                return (
                  <box
                    width={width}
                    height={3}
                    onMouseOver={() => setOver(true)}
                    onMouseOut={() => setOver(false)}
                    onMouseUp={(e: any) => {
                      if (e.button === 0) void sessionAction(currentSession(), action)
                    }}
                  >
                    <text selectable={false} fg={fill()}>{"▂".repeat(width)}</text>
                    <text selectable={false} bg={fill()} attributes={1} fg={pending() && !active() ? c.faint() : action === "delete" ? c.attention() : action === "review" ? c.accent() : c.text()}>
                      {`  ${caption()}  `}
                    </text>
                    <text selectable={false} fg={fill()}>{"\u{1FB82}".repeat(width)}</text>
                  </box>
                )
              }}
            </For>
            <box flexGrow={1} />
            <box
              paddingLeft={1}
              onMouseOver={() => setHover(true)}
              onMouseOut={() => setHover(false)}
              onMouseUp={() => {
                try {
                  ctx.keymap.dispatch?.("session.messages_last_user")
                } catch {}
              }}
            >
              <text fg={hover() ? c.text() : c.faint()}>Jump to my last prompt ↑</text>
            </box>
          </box>
        )
      },
    })

    // ---- Right panel footer: which repo a worktree belongs to --------------
    // opencode's own footer shows the session's folder and branch; for a
    // worktree that is a generated name under ~/.local/share/opencode, so name
    // the repo it was made from on the line below.
    ctx.ui.slot({
      append: "sidebar.footer",
      render: (input: { sessionID: string }) => {
        const where = createMemo(() => {
          try {
            return sessionLocation(input.sessionID)
          } catch {
            return undefined
          }
        })
        const repo = () => {
          const w = where()
          if (!w || !w.project || w.directory === w.project) return undefined
          const path = ctx.ui.format?.path?.(w.project) ?? w.project
          // Trim from the left so the repo's own name stays visible.
          const room = PANEL_WIDTH - 4 - "⎇ worktree of ".length
          return "⎇ worktree of " + (path.length <= room ? path : "…" + path.slice(path.length - room + 1))
        }
        return (
          <Show when={repo()}>
            <text fg={c.muted()} onMouseUp={() => openFolder(where()?.project)}>{repo()}</text>
          </Show>
        )
      },
    })

    // ---- Status file for the Hammerspoon menu bar --------------------------
    const file = join(STATUS_DIR, `${process.pid}.json`)
    const writeStatus = () => {
      try {
        mkdirSync(STATUS_DIR, { recursive: true })
        const wait = waiting()
        const list = tabs().map((t) => ({ id: t.sessionID, title: t.title, busy: Boolean(t.busy), attention: Boolean(t.attention) || wait.has(t.sessionID), active: Boolean(t.active) }))
        for (const id of wait) if (!list.some((t) => t.id === id)) list.push({ id, title: titles.get(id) ?? id, busy: false, attention: true, active: false })
        writeFileSync(file, JSON.stringify({ pid: process.pid, updated: Date.now(), tabs: list }))
      } catch {}
    }
    writeStatus()
    const statusTimer = setInterval(writeStatus, 2000)
    const stopListen = ctx.data.listen?.(() => writeStatus())
    return () => {
      stopVersions()
      limitRequests.abort()
      history?.close()
      history = undefined
      stopFinderLinks?.()
      stopReviewEvents.forEach((stop) => stop())
      clearInterval(statusTimer)
      clearInterval(waitingTimer)
      clearInterval(retitleTimer)
      if (typeof stopRoute === "function") stopRoute()
      if (typeof stopReport === "function") stopReport()
      if (typeof stopCommands === "function") stopCommands()
      if (typeof stopListen === "function") stopListen()
      rmSync(file, { force: true })
    }
  },
})
