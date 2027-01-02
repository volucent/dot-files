/** @jsxImportSource @opentui/solid */
// Workbench: a Claude-desktop-like layout for opencode, built only on
// opencode's plugin API and its own database (no third-party code).
//
// - Left: persistent pins, then all other waiting sessions oldest first, working
//   sessions and history. Hover a row or use the command palette to pin it.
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
// - Ctrl+X N (⌘N) offers a new worktree or the main checkout. Set the
//   default on the project page. Project history includes worktrees (⎇).
// - The repo a new session goes to follows what you are looking at, not where
//   opencode was started: the open session's project, the open project page,
//   or else the project you worked in last. "+" starts a session in a project.
// - Right: the session's Linear ticket and its GitLab/GitHub MR, PR or branch
//   (click to open), worktree status, and usage
//   for the session tree and today. Context stays below the prompt.
// - Middle: original repo and session title above the conversation, and
//   "Jump to my last prompt" above the prompt box.
// - A small grey lizard at the bottom of the left panel that blinks now and then.
// - Status file for the Hammerspoon menu bar (see hammerspoon/opencode.lua).
import { Plugin } from "@opencode/plugin/tui"
import { useKeyboard } from "@opentui/solid"
import { TextRenderable } from "@opentui/core"
import { messageStamp } from "./timestamps"
import { marathonReader } from "./marathon"
import { openReview, openShortcut, readAliases, repoLabels, repoNames, reviewOptions, reviewShortcuts, reviewTargets, type ReviewApp } from "./external-review"
import { createEffect, createMemo, createSelector, createSignal, For, Show, on, onCleanup, untrack } from "solid-js"
import { mkdirSync, writeFileSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { modelTag, snapshotModel, usageLabel } from "./model"
import { claudeMeters, limitLine, readCodexLimits, type Meter } from "./limits"
import { hardwareReader, HARDWARE_MS } from "./hardware"
import { stableRows, threadTitle } from "./rows"
import { attentionQueue } from "./attention"
import { readChainReviews, reportTitle, type ChainReview } from "./chain-reviews"
import { FROG_FRAMES, FROG_PALETTE } from "./frog"
import { loadTitled, markTitled, reviewTitle } from "./titles"
import { loadSettings, saveSettings, type Settings } from "./settings"
import { cleanupSession, reviewWithAstra } from "./session-actions"
import { gitInfo, sessionReviews, linearTicket, linearUrl, branchUrl, openUrl, installFinderLinks, openLocal, type Remote, type Review } from "./links"
import {
  historyReader, sessionTree, sessionProjects, projectSessions, sessionLocation, sessionTexts, reviewTexts,
  usageOfTree, usageReader, modelHistory, latestClaudeLimits, lastProject, subagentCount, subagents, recentRoots, cleanupFamily, iterationUntil,
  initialInbox, pendingReviews, reviewTarget, sessionPreview, type ReviewInbox, type SessionRow, type Subagent, type Usage,
} from "./db"

const REFRESH_MS = 3000
const PROJECT_REFRESH_MS = 30_000
const ROOT_LIMIT = 40
// Last measured position of the tab column, kept across slot re-creation.
let lastBox = { x: 0, y: 0 }
const STATUS_DIR = join(homedir(), ".local/state/opencode-workbench")

const PAGE = "project"
const QUEUE = "session-list"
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
const LIZARD_MIN_HEIGHT = 32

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

const sectionIcons = {
  Pinned: "\uf435",
  Review: "\u{f0cbc}",
  Parked: "󰏤",
  Working: "\u{f0996}",
  Recent: "\uf1da",
  "MR reviews": "\uf407",
}
type Section = { label: keyof typeof sectionIcons; detail?: number }
type QueueName = Exclude<Section["label"], "MR reviews">
type Row =
  | ({ kind: "section" } & Section)
  | { kind: "group"; label: string; dir: string }
  | { kind: "report"; report: ChainReview }
  | (SessionRow & { kind: "session" })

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
    const readHardware = hardwareReader()
    const marathons = poll(marathonReader())
    const marathonEnd = (id: string) => marathons().value?.get(id)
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
    const openQueue = (section: QueueName) => openPage(QUEUE, { section })
    const currentQueue = (): QueueName | undefined => {
      const route = ctx.ui.router.current()
      return route?.type === "plugin" && route.name === QUEUE ? route.data?.section : undefined
    }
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
    const [approvals, setApprovals] = createSignal(new Set<string>())
    const titles = new Map<string, string>()
    const idsOf = (res: any): string[] =>
      (res?.data ?? []).map((r: any) => r?.sessionID ?? r?.session_id ?? r?.session?.id).filter(Boolean)
    const refreshWaiting = async () => {
      const ids = new Set<string>()
      const permissions = new Set<string>()
      const add = (list: unknown, approval = false) => {
        if (Array.isArray(list)) for (const id of list) if (typeof id === "string") {
          ids.add(id)
          if (approval) permissions.add(id)
        }
      }
      try { add(ctx.data.session.permission.sessions(), true) } catch {}
      try { add(ctx.data.session.form.sessions()) } catch {}
      add(tabs().filter((t) => t.attention).map((t) => t.sessionID))
      try { add(idsOf(await ctx.client.permission.request.list({})), true) } catch {}
      try { add(idsOf(await ctx.client.form.list({}))) } catch {}
      if (!Bun.deepEquals(permissions, approvals())) setApprovals(permissions)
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

    // ---- New session: project defaults and one-time checkout choice --------
    const repoIcon = "\u{f0ccf}"
    const worktreeIcon = "\ue5fe"
    const [settings, setSettings] = createSignal<Settings>(loadSettings())
    const projectUsesWorktree = (project: string) => settings().projects[project]?.worktree ?? true
    const setProjectUsesWorktree = (project: string, value: boolean) => {
      const next = { ...settings(), projects: { ...settings().projects, [project]: { ...settings().projects[project], worktree: value } } }
      setSettings(next)
      saveSettings(next)
    }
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
    const [pins, savePins] = ctx.storage.store("pinned-sessions", { initial: { ids: [] as string[] } })
    const pinIDs = createMemo<string[]>(() => [...pins.ids])
    const isPinned = (id: string) => pinIDs().includes(id)
    const togglePin = async (id?: string) => {
      if (!id) return
      const remove = isPinned(id)
      try {
        await savePins((draft: { ids: string[] }) => {
          draft.ids = draft.ids.filter(value => value !== id)
          if (!remove) draft.ids.unshift(id)
        })
        toast(remove ? "Session unpinned" : "Session pinned")
      } catch {
        toast("Could not save pinned sessions", "error")
      }
    }
    const rootSession = () => {
      const id = currentSession()
      if (!id) return
      try {
        return ctx.data.session.root(id) ?? id
      } catch {
        return id
      }
    }
    // Both the sidebar and the center list use the same snapshot and order.
    const readRecent = historyReader(sessionTree)
    const tree = poll(() => readRecent(ROOT_LIMIT, rootSession() ?? "", waiting(), reviewIDs(), pinIDs()))
    createEffect(on([reviewIDs, waiting, pinIDs, rootSession], tree.refresh, { defer: true }))
    const sessions = createMemo(() => tree().value, undefined, { equals: (a, b) => a === b || Bun.deepEquals(a, b) })
    const data = createMemo(() => {
      const rows = sessions() ?? []
      for (const s of rows) if (s.title) titles.set(s.id, s.title)
      return attentionQueue(rows, waiting(), pinIDs(), inbox.parked)
    })
    const sections = createMemo(() => {
      const { pinned, pending, parked, working, recent } = data()
      return { Pinned: pinned, Review: pending, Parked: parked, Working: working, Recent: recent }
    })
    const isParked = (id: string) => data().parked.some(s => s.id === id)
    const canPark = (s: SessionRow) => s.unread || waiting().has(s.id)
    const currentReview = createMemo(() => sessions()?.find(s => s.id === currentSession() && canPark(s)))
    const setParked = async (s: SessionRow, park: boolean) => {
      try {
        if (!canPark(s) || reviewTarget(s.id, true)?.updated !== s.updated) {
          tree.refresh()
          toast("The thread changed. Check its latest response.", "warning")
          return
        }
        await saveInbox((draft: ReviewInbox) => {
          if (park) {
            draft.parked ??= {}
            draft.parked[s.id] = s.updated
          } else if (draft.parked?.[s.id] === s.updated) delete draft.parked[s.id]
        })
        toast(park ? "Session parked" : isPinned(s.id) ? "Restored to Pinned" : "Restored to Review")
      } catch (e) {
        saveError(e)
      }
    }
    const togglePark = () => {
      const s = currentReview()
      if (s) void setParked(s, !isParked(s.id))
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
          if (draft.parked) delete draft.parked[id]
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
        let directory = project
        if (info?.project?.id !== "global") {
          if (!info?.project?.id || !project) throw new Error("Cannot determine the worktree project")
          const worktree = { title: `${worktreeIcon}  New worktree`, value: "worktree" }
          const main = { title: `${repoIcon}  Main checkout`, value: "main" }
          const [preferred, other] = projectUsesWorktree(project) ? [worktree, main] : [main, worktree]
          const choice = await ctx.ui.dialog.select({
            title: `New session · ${basename(project)}`,
            options: [{ ...preferred, description: "Default" }, other],
          })
          if (!choice) return
          if (choice === "worktree") {
            toast("Creating worktree…")
            const wt = await ctx.client.worktree.create({ projectID: info.project.id })
            if (!wt?.directory || resolve(wt.directory) === resolve(project)) throw new Error("No separate worktree returned")
            directory = wt.directory
          }
        }
        const session = await ctx.client.session.create({ location: { directory } })
        ctx.ui.router.navigate({ type: "session", sessionID: session.id })
        if (directory !== project) toast(`New session in worktree ${basename(directory)}`)
      } catch (e: any) {
        toast(`Failed to create session: ${e?.message ?? e}`, "error")
      } finally {
        creating = false
      }
    }
    // Share discovery between the composer and the right Session panel.
    const shortcuts = poll(() => {
      const id = rootSession()
      if (!id) return []
      const family = cleanupFamily(id)
      const current = currentSession()
      return reviewShortcuts(family, family.find(s => s.id === current)?.directory)
    }, 15_000)
    createEffect(on([currentSession, rootSession], shortcuts.refresh, { defer: true }))
    const shortcutRows = createMemo(() => shortcuts().value?.slice(0, 3) ?? [], undefined, { equals: Bun.deepEquals })
    const aliases = poll(readAliases)
    const [names, setNames] = createSignal(new Map<string, string>())
    createEffect(() => {
      const rows = shortcutRows()
      void repoNames(rows).then(result => {
        if (rows === shortcutRows()) setNames(result)
      })
    })
    const labels = createMemo(() => repoLabels(shortcutRows(), names(), aliases().value), undefined, { equals: Bun.deepEquals })
    const externalReview = async () => {
      const id = rootSession()
      if (!id) return
      try {
        const targets = await reviewTargets(cleanupFamily(id))
        if (!targets.length) return toast("No local Git worktrees found", "warning")
        const choice = await ctx.ui.dialog.select({
          title: "Open worktree or branch diff",
          options: reviewOptions(targets, repoLabels(targets, await repoNames(targets), aliases().value)),
        })
        if (choice) await openReview(choice)
      } catch (e: any) {
        toast(`Could not open review: ${e?.message ?? e}`, "error")
      }
    }
    const [leftHidden, setLeftHidden] = createSignal(false)
    const toggleLeft = () => setLeftHidden(hidden => !hidden)
    const stopCommands = ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "workbench.session.toggle-left",
          title: leftHidden() ? "Show left panel" : "Hide left panel",
          group: "Session",
          palette: true,
          enabled: () => !!currentSession(),
          run: toggleLeft,
        },
        {
          id: "workbench.session.external-review",
          title: "Open worktree or branch diff externally",
          group: "Session",
          palette: true,
          enabled: () => !!currentSession(),
          run: () => void externalReview(),
        },
        {
          id: "workbench.session.new",
          title: "New session…",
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
          id: "workbench.session.toggle-pin",
          title: isPinned(currentSession() ?? "") ? "Unpin session" : "Pin session",
          group: "Session",
          palette: true,
          enabled: () => !!currentSession(),
          run: () => void togglePin(currentSession()),
        },
        {
          id: "workbench.session.toggle-park",
          title: isParked(currentSession() ?? "") ? "Restore parked session" : "Park session",
          group: "Session",
          palette: true,
          enabled: () => !!currentReview(),
          run: togglePark,
        },
        {
          id: "workbench.session.parked",
          title: "Show parked sessions",
          group: "Session",
          palette: true,
          run: () => openQueue("Parked"),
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
              {"◆ " + reportTitle(report)}
            </text>
            <text ref={(el: any) => (button = el)} width={1} flexShrink={0} fg={c.accent()} selectable={false}>{over() ? "✓" : " "}</text>
          </box>
          <box height={1} flexDirection="row">
            <text flexGrow={1} fg={c.muted()} wrapMode="none" truncate>{report.project}</text>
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
      const rowKey = (row: Row) => {
        if (row.kind === "session") return row.id
        if (row.kind === "report") return row.report.url
        return row.kind === "group" ? row.dir : row.label
      }
      const retain = stableRows<Row>(rowKey)
      const clock = poll(Date.now, 60_000)
      const now = () => clock().value ?? Date.now()
      let refreshDirectoryAt = 0
      const [directory, setDirectory] = createSignal<Row[]>([])
      function refreshDirectory() {
        if (!projects() || Date.now() < refreshDirectoryAt) return
        setDirectory(sessionProjects()
          .map((dir) => ({ kind: "group" as const, dir, label: basename(dir) || dir }))
          .sort((a, b) => a.label.localeCompare(b.label) || a.dir.localeCompare(b.dir)))
        refreshDirectoryAt = Date.now() + PROJECT_REFRESH_MS
      }
      createEffect(on([tree, projects], () => {
        try { refreshDirectory() } catch { toast("Could not read projects", "error") }
      }))
      const list = createMemo(() => {
        if (projects()) return retain(directory())
        const rows: Row[] = []
        const add = (label: Section["label"], items: SessionRow[], detail?: Section["detail"]) => {
          if (!items.length) return
          rows.push({ kind: "section", label, detail })
          for (const s of items) rows.push({ ...s, kind: "session" })
        }
        const { pinned, pending, parked, working, recent } = data()
        if (pinned.length) {
          for (const s of pinned) rows.push({ ...s, kind: "session" })
          add("Review", pending, pending.length)
        } else {
          for (const s of pending) rows.push({ ...s, kind: "session" })
        }
        rows.push({ kind: "section", label: "Parked", detail: parked.length })
        add("Working", working, working.length)
        if (outstanding().length) {
          rows.push({ kind: "section", label: "MR reviews", detail: outstanding().length })
          for (const report of outstanding()) rows.push({ kind: "report", report })
        }
        add("Recent", recent, recent.length)
        return retain(rows)
      })
      let scroller: any
      const showProjects = (next: boolean) => {
        if (projects() === next) return
        refreshDirectoryAt = 0
        setProjects(next)
        if (scroller) scroller.scrollTop = 0
      }
      // The project a new session would go to right now (see currentProject).
      const target = createMemo(() => currentProject())
      const SectionHeading = (props: Section) => (
        <text fg={currentQueue() === props.label || isHovered("section:" + props.label) ? c.accent() : c.muted()}
          attributes={1} wrapMode="none" truncate selectable={false}
          onMouseOver={() => setHovered("section:" + props.label)}
          onMouseOut={() => hovered() === "section:" + props.label && setHovered("")}
          onMouseUp={(e: any) => {
            if (e.button !== 0) return
            if (props.label === "MR reviews") void chooseReport()
            else openQueue(props.label)
          }}>
          {`${sectionIcons[props.label]}  ${props.label}${props.detail == null ? "" : ` (${props.detail})`}`}
        </text>
      )
      const renderRow = (row: Row) => {
        if (row.kind === "section") return <SectionHeading label={row.label} detail={row.detail} />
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
              <text
                flexGrow={1}
                wrapMode="none"
                truncate
                fg={active() || isTarget() ? c.text() : c.accent()}
                attributes={active() || isTarget() ? 1 : 0}
              >
                {(active() ? "▸ " : "") + row.label}
              </text>
              <text flexShrink={0} fg={isHovered("group:" + row.dir) ? c.text() : c.faint()}>
                +
              </text>
            </box>
          )
        }
        const current = () => row.id === currentSession()
        const needsInput = () => waiting().has(row.id)
        const mark = () => {
          if (needsInput()) return approvals().has(row.id) ? "? " : "! "
          if (row.unread) return ""
          if (row.iterating && !marathonEnd(row.id)) return "◷ "
          return ""
        }
        const fg = () => {
          if (needsInput()) return c.attention()
          if (row.unread) return c.accent()
          if (row.busy || row.iterating) return c.busy()
          return c.text()
        }
        const overRow = () => isHovered("tree:" + row.id)
        const [overProject, setOverProject] = createSignal(false)
        // opentui delivers the click to the row, not to the button
        // inside it, so the row checks whether it landed on the button.
        let actionEl: any
        let projectEl: any
        let pinEl: any
        let parkEl: any
        const project = basename(row.project) || row.project
        // Reserve space for the row action so hover never shifts a title.
        const title = createMemo(() => threadTitle(row.title ?? "New session", width() - 3 - Bun.stringWidth(mark())))
        const elapsed = createMemo(() => age(row.updated, now()))
        const action = rowAction((id) => {
          if (row.unread) void setReview(id, false, row.updated)
          else void sessionAction(id, "delete", tree.refresh)
        })
        const onAction = (e: any) => overRow() && e.y === actionEl.y && e.x === actionEl.x
        const hit = (e: any, el: any) => el && e.y === el.y && e.x >= el.x && e.x < el.x + el.width
        const onProject = (e: any) => hit(e, projectEl)
        const pin = rowAction(id => void togglePin(id))
        const onPin = (e: any) => overRow() && hit(e, pinEl)
        const park = rowAction(() => void setParked(row, true))
        const onPark = (e: any) => overRow() && canPark(row) && hit(e, parkEl)
        const status = () => (needsInput() ? (approvals().has(row.id) ? "Approve" : "Input") : "")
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
              pin.cancel()
              park.cancel()
              setOverProject(false)
              if (hovered() === "tree:" + row.id) setHovered("")
            }}
            onMouseDown={(e: any) => {
              if (!row.id || e.button !== 0) return
              if (onPin(e)) return pin.press(row.id)
              if (onPark(e)) return park.press(row.id)
              if (onAction(e)) return action.press(row.id)
              if (onProject(e)) return openProject(row.project)
              ctx.ui.router.navigate({ type: "session", sessionID: row.id })
            }}
            onMouseUp={(e: any) => {
              pin.release(onPin(e) ? row.id : undefined, e)
              park.release(onPark(e) ? row.id : undefined, e)
              action.release(onAction(e) ? row.id : undefined, e)
            }}
          >
            <box flexDirection="row" height={1} overflow="hidden">
              <Show when={mark()}>
                <text flexShrink={0} fg={fg()}>{mark()}</text>
              </Show>
              <text flexGrow={1} fg={fg()} attributes={current() && !row.unread && !needsInput() && !row.busy && !row.iterating ? 1 : 0} wrapMode="none" truncate>
                {title()}
              </text>
              <text ref={(el: any) => (actionEl = el)} width={1} flexShrink={0} selectable={false} fg={overRow() && !row.unread ? c.attention() : c.accent()}>
                {overRow() ? (row.unread ? "✓" : "×") : current() ? "▐" : " "}
              </text>
            </box>
            <box flexDirection="row" height={1} overflow="hidden">
              <text
                ref={(el: any) => (projectEl = el)}
                wrapMode="none"
                truncate
                fg={overProject() ? c.accent() : c.faint()}
                attributes={overProject() ? 8 : 0}
              >
                {project}
              </text>
              <Show when={marathonEnd(row.id)}>
                {(end) => <text flexShrink={0} fg={c.busy()}>{`  ◷ ${end()}`}</text>}
              </Show>
              <box flexGrow={1} />
              {/* Mounting a new mouse target under the pointer can trigger row mouse-out. */}
              <text ref={(el: any) => (parkEl = el)} flexShrink={0} selectable={false} fg={c.accent()}>
                {overRow() && canPark(row) ? " Park" : ""}
              </text>
              <text ref={(el: any) => (pinEl = el)} flexShrink={0} selectable={false} fg={overRow() ? c.accent() : c.muted()}>
                {overRow() ? (isPinned(row.id) ? " Unpin" : " Pin") : status() && width() >= 27 ? " " + status() : ""}
              </text>
              <text flexShrink={0} fg={c.faint()}>
                {" " + elapsed()}
              </text>
              <text width={1} flexShrink={0} fg={c.accent()}>{current() ? "▐" : " "}</text>
            </box>
          </box>
        )
      }
      return (
        <box flexDirection="column" height={Math.max(2, props.height())}>
          <box flexDirection="row" height={1} flexShrink={0} columnGap={1}>
            <Show when={projects()} fallback={
              <Show when={data().pinned.length} fallback={
                <Show when={data().pending.length > 0}>
                  <SectionHeading label="Review" detail={data().pending.length} />
                </Show>
              }>
                <SectionHeading label="Pinned" detail={data().pinned.length} />
              </Show>
            }>
              <text fg={c.accent()} onMouseDown={() => showProjects(false)}>‹ Back</text>
            </Show>
            <box flexGrow={1} />
            <text flexShrink={0} fg={projects() ? c.text() : c.accent()} attributes={projects() ? 1 : 0} onMouseDown={() => showProjects(true)}>
              {projects() ? "Projects" : width() < 28 ? " ›" : "Projects ›"}
            </text>
          </box>
          <Show when={tree().error || reviews().error}>
            <text fg={c.attention()}>{cut("db: " + (tree().error || reviews().error), width() - 2)}</text>
          </Show>
          <Show when={chain().error}>
            <text fg={c.attention()} onMouseUp={chooseReport}>Chain Reviewer unavailable</text>
          </Show>
          <scrollbox ref={(el: any) => (scroller = el)} flexGrow={1} minHeight={0}>
            <For each={list()}>{renderRow}</For>
          </scrollbox>
        </box>
      )
    }

    // The CLI has no message slot. Anchor labels to transcript rows so they
    // scroll with their messages and don't change the host's measured heights.
    function findTranscript(node: any, depth = 4): any {
      if (node.id?.startsWith("scrollbox-")) return node
      if (depth) for (const child of node.getChildren?.() ?? []) {
        const scroll = findTranscript(child, depth - 1)
        if (scroll) return scroll
      }
    }
    const stamped = new WeakMap<object, { id: string; day: string; label: TextRenderable }>()
    function stampMessages(pane: any, sessionID: string) {
      const transcript = findTranscript(pane)
      if (!transcript) return
      const now = new Date()
      const day = now.toDateString()
      for (const row of transcript.getChildren()) {
        // A long reply can start above the viewport while its end is visible.
        if (!row.id?.startsWith("msg_") || row.y + row.height < transcript.y || row.y >= transcript.y + transcript.height) continue
        const prev = stamped.get(row)
        if (prev?.id === row.id && prev?.day === day && !prev.label.isDestroyed) continue
        prev?.label.destroy()
        stamped.delete(row)
        const stamp = messageStamp(ctx.data.session.message.get(sessionID, row.id), now)
        if (!stamp) continue
        const label = new TextRenderable(ctx.renderer, {
          ...stamp, fg: c.faint(), position: "absolute", right: 2, height: 1, selectable: false,
        })
        row.add(label)
        stamped.set(row, { id: row.id, day, label })
      }
    }

    // The native viewer already draws a three-part rule across the patch
    // and its gutters. Keep its hit targets and file navigation intact.
    const styledDiffNodes = new WeakSet<object>()
    function styleDiffFiles(patches: any) {
      for (const file of patches.getChildren()) {
        const parts = file.getChildren?.()
        const header = parts?.at(-1)?.getChildren?.()[0]
        if (!header?.id?.startsWith("diff-file-header-")) continue
        if (!styledDiffNodes.has(header)) {
          header.height = 3
          header.paddingTop = 1
          styledDiffNodes.add(header)
        }
        const name = header.getChildren()[0]?.getChildren?.()[0]
        if (name instanceof TextRenderable && !styledDiffNodes.has(name)) {
          name.attributes |= 1
          styledDiffNodes.add(name)
        }
        if (parts.length !== 2 || parts[0].height !== 1) continue
        const rule = parts[0]
        if (!styledDiffNodes.has(rule)) {
          rule.marginTop = 1
          styledDiffNodes.add(rule)
        }
        for (const segment of rule.getChildren()) {
          if (styledDiffNodes.has(segment) || !segment.border?.includes?.("top")) continue
          segment.borderColor = c.muted()
          styledDiffNodes.add(segment)
        }
      }
    }

    // Follow the actual sidebar, including automatic layout changes and Ctrl+X B.
    // During a resize the docked and overlay slots can briefly coexist.
    const [panelCount, setPanelCount] = createSignal(0)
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
          <text flexShrink={0} fg={c.accent()} selectable={false}
            onMouseUp={(e: any) => { if (e.button === 0) toggleLeft() }}>
            {leftHidden() ? "Show left  " : "Hide left  "}
          </text>
          <Show when={parent()}>
            {(id) => <text fg={c.accent()} flexShrink={0} onMouseUp={() => ctx.ui.router.navigate({ type: "session", sessionID: id() })}>← Parent  ·  </text>}
          </Show>
          <Show when={!marathonEnd(props.id) && deadline().value}>
            {(until) => <text fg={c.busy()} flexShrink={0}>{`◷ until ${new Date(until()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}  ·  `}</text>}
          </Show>
          <Show when={repo()}>
            <text fg={c.accent()} attributes={1} flexShrink={0}>{repo()}</text>
          </Show>
          <Show when={marathonEnd(props.id)}>
            {(end) => <text fg={c.busy()} flexShrink={0}>{`  ◷ until ${end()}`}</text>}
          </Show>
          <Show when={repo() || marathonEnd(props.id)}>
            <text fg={c.faint()}>{"  ·  "}</text>
          </Show>
          <text flexGrow={1} fg={c.text()} wrapMode="none" truncate>{title()}</text>
          <Show when={currentReview()}>
            <text flexShrink={0} fg={c.accent()} selectable={false} onMouseUp={(e: any) => e.button === 0 && togglePark()}>
              {isParked(props.id) ? "  Restore" : "  Park"}
            </text>
          </Show>
          <Show when={props.width >= 71 && !parent()}>
            <text flexShrink={0} fg={toReview().has(props.id) ? c.accent() : c.muted()} onMouseUp={(e: any) => e.button === 0 && toggleReview()}>
              {toReview().has(props.id) ? "  ✓ Reviewed" : "  Mark for review"}
            </text>
          </Show>
          <text flexShrink={0} fg={c.accent()} selectable={false}
            onMouseUp={(e: any) => { if (e.button === 0) ctx.keymap.dispatch("session.sidebar.toggle") }}>
            {panelCount() > 0 ? "  Hide right" : "  Show right"}
          </text>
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
        // Workbench overlays the native vertical tabs. Collapse their layout
        // column and resize handle together, leaving tab navigation enabled.
        let collapsed: any[] = []
        const restoreLeft = () => {
          for (const node of collapsed) if (!node.isDestroyed) node.visible = true
          collapsed = []
        }
        let zeroSince = 0
        const measure = () => {
          if (!anchor) return
          const next = { x: anchor.x ?? 0, y: anchor.y ?? 0 }
          const session = currentSession() && anchor.parent?.findDescendantById?.("session-pane")
          if (!session || !leftHidden()) {
            if (collapsed.length) restoreLeft()
          } else if (next.x >= 16 && !collapsed.length) {
            const main = anchor.parent
            const [tabs, body, grip] = main?.parent?.getChildren?.() ?? []
            if (body === main && tabs?.x === 0 && tabs.width === next.x && tabs.visible) {
              collapsed = [tabs]
              if (grip?.visible && grip.width <= 2 && grip.x === next.x - 1) collapsed.push(grip)
              for (const node of collapsed) node.visible = false
            }
          }
          if (session !== pane) {
            if (pane) pane.paddingTop = 0
            pane = session
            if (pane) pane.paddingTop = 1
          }
          const patches = session && anchor.parent?.findDescendantById?.("diff-patches")
          if (patches) styleDiffFiles(patches)
          // Full-screen diffs keep the hidden session pane mounted.
          if (pane?.width && pane.visible !== false) {
            stampMessages(pane, currentSession()!)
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
          restoreLeft()
          if (pane) pane.paddingTop = 0
        })
        const width = () => Math.max(0, box().x - 1)
        const height = () => Math.max(1, (ctx.renderer?.height ?? 40) - 1)
        return (
          <box position="absolute" left={0} top={0} width={1} height={1} ref={(el: any) => { anchor = el; setTimeout(measure, 0) }}>
            <Show when={currentSession() ? header() : undefined}>
              {(bar) => (
                <box position="absolute" left={bar().left} top={bar().top} height={1} width={bar().width}>
                  <SessionHeader id={currentSession()!} width={bar().width} />
                </box>
              )}
            </Show>
            <Show when={width() >= 16 && !(currentSession() && leftHidden()) && !pageDir() && !onReportPage() && !currentQueue()}>
              <box
                position="absolute"
                left={-box().x}
                top={-box().y}
                width={width()}
                height={height()}
                backgroundColor={c.bg()}
                zIndex={50}
                flexDirection="column"
              >
                <SessionTree width={width} height={() => height() - (height() >= LIZARD_MIN_HEIGHT ? FROG_HEIGHT : 0)} />
                <box flexGrow={1} />
                <Show when={height() >= LIZARD_MIN_HEIGHT}>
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

    const stopQueue = ctx.ui.router.register({
      name: QUEUE,
      render: (props: { data?: { section?: QueueName; backTo?: string } }) => {
        const section = () => props.data?.section ?? "Review"
        const left = lastBox.x > 16 ? lastBox.x - 1 : 33
        const height = () => ctx.renderer?.height ?? 40
        const width = () => Math.max(16, (ctx.renderer?.width ?? 120) - left - 6)
        const clock = poll(Date.now, 60_000)
        const retain = stableRows<SessionRow>(s => s.id)
        const rows = createMemo(() => retain(sections()[section()]))
        const previewHeight = 4
        const rowHeight = previewHeight + 1 // divider between sessions
        const livePreview = poll(Date.now, 10_000)
        const [selected, select] = createSignal("")
        const index = createMemo(() => Math.max(0, rows().findIndex(s => s.id === selected())))
        const open = (s: SessionRow) => ctx.ui.router.navigate({ type: "session", sessionID: s.id })
        const back = () => ctx.ui.router.navigate(plainRoute({ type: "session", sessionID: props.data?.backTo }))
        let scroll: any
        createEffect(on(section, () => {
          select("")
          if (scroll) scroll.scrollTop = 0
        }))
        const move = (to: number) => {
          const i = Math.max(0, Math.min(rows().length - 1, to))
          if (!rows()[i]) return
          select(rows()[i].id)
          const view = scroll.viewport?.height ?? 10
          const top = rowHeight * i
          if (top < scroll.scrollTop) scroll.scrollTop = top
          else if (top + previewHeight > scroll.scrollTop + view) scroll.scrollTop = top + previewHeight - view
        }
        useKeyboard(({ name }: any) => {
          if (name === "escape") back()
          else if (name === "down" || name === "j") move(index() + 1)
          else if (name === "up" || name === "k") move(index() - 1)
          else if (name === "home") move(0)
          else if (name === "end") move(rows().length - 1)
          else if ((name === "enter" || name === "return") && rows()[index()]) open(rows()[index()])
        })
        return (
          <box flexDirection="row" width={ctx.renderer?.width ?? 120} height={height()}>
            <box width={left} backgroundColor={c.bg()}>
              <SessionTree width={() => left} height={() => height() - (height() >= LIZARD_MIN_HEIGHT ? FROG_HEIGHT : 0)} />
              <Show when={height() >= LIZARD_MIN_HEIGHT}><Lizard bg={c.bg} /></Show>
            </box>
            <box flexGrow={1} minWidth={0} paddingLeft={2} paddingRight={1}>
              <box flexDirection="row" height={2}>
                <text fg={c.text()} attributes={1}>{`${section()} (${rows().length})`}</text>
                <box flexGrow={1} />
                <text fg={c.muted()} onMouseUp={back}>Esc · Back</text>
              </box>
              <Show when={!rows().length}><text fg={c.muted()}>No sessions here.</text></Show>
              <scrollbox ref={(el: any) => (scroll = el)} flexGrow={1} minHeight={0} focused>
                <For each={rows()}>{(s, i) => {
                  const preview = createMemo(() => {
                    if (s.busy || s.iterating) livePreview()
                    try { return sessionPreview(s.id) } catch { return undefined }
                  })
                  const status = () => approvals().has(s.id) ? "Approval needed" : waiting().has(s.id) ? "Input needed"
                    : s.unread ? "Review" : s.busy || s.iterating ? "Working" : "Recent"
                  const color = () => canPark(s) ? c.accent() : s.busy || s.iterating ? c.busy() : c.text()
                  return (
                    <>
                    <Show when={i() > 0}>
                      <text height={1} flexShrink={0} selectable={false} wrapMode="none" fg={c.faint()}>{"─".repeat(width())}</text>
                    </Show>
                    <box height={previewHeight} flexShrink={0}
                      backgroundColor={index() === i() ? c.selected() : undefined}
                      onMouseOver={() => select(s.id)}>
                      <box flexDirection="row" height={1}>
                        <text flexGrow={1} wrapMode="none" truncate fg={color()} attributes={1}
                          onMouseUp={(e: any) => e.button === 0 && open(s)}>{s.title || "New session"}</text>
                        <Show when={s.unread}>
                          <text fg={c.accent()} flexShrink={0} selectable={false}
                            onMouseUp={(e: any) => e.button === 0 && void setReview(s.id, false, s.updated)}>  ✓ Reviewed</text>
                        </Show>
                        <Show when={canPark(s)}>
                          <text fg={c.accent()} flexShrink={0} selectable={false}
                            onMouseUp={(e: any) => e.button === 0 && void setParked(s, !isParked(s.id))}>
                            {isParked(s.id) ? "  Restore" : "  Park"}
                          </text>
                        </Show>
                      </box>
                      <box height={3} onMouseUp={(e: any) => e.button === 0 && open(s)}>
                        <box flexDirection="row" height={1} width={width()} overflow="hidden">
                          <text fg="#83c9d4" attributes={1} flexShrink={0}>{threadTitle(basename(s.project), width())}</text>
                          <text fg={c.muted()} wrapMode="none" truncate>{` · ${status()} · ${ago(s.updated, clock().value ?? Date.now())} · ${s.directory.replace(homedir(), "~")}`}</text>
                        </box>
                        <text fg={c.text()}>{threadTitle(preview()?.prompt ?? "", width())}</text>
                        <text fg={c.muted()}>{threadTitle(preview()?.reply ?? "", width())}</text>
                      </box>
                    </box>
                    </>
                  )
                }}</For>
              </scrollbox>
            </box>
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
            <box width={leftW()} height={screenH()} backgroundColor={c.bg()} flexDirection="column">
              <SessionTree width={leftW} height={() => screenH() - (screenH() >= LIZARD_MIN_HEIGHT ? FROG_HEIGHT : 0)} />
              <box flexGrow={1} />
              <Show when={screenH() >= LIZARD_MIN_HEIGHT}>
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
                    const mark = () => (needsInput() ? "! " : s()?.iterating ? "◷ " : s() && s()!.directory !== directory() ? "⎇ " : "  ")
                    const fg = () => (needsInput() ? c.attention() : s()?.unread ? c.accent() : s()?.busy || s()?.iterating ? c.busy() : selected() ? c.text() : c.muted())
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
                        <text fg={fg()} attributes={selected() && !s()?.unread && !needsInput() && !s()?.busy && !s()?.iterating ? 1 : 0}>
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
    type Links = { root: string; ticket?: string; reviews?: Review[]; branch?: string; remote?: Remote }
    // Ghostty bundles the Git icons. Use a striped circle for Linear so the
    // sidebar doesn't require installing a separate brand font.
    const linkIcons = { Linear: "◍", MR: "\uf407", PR: "\uf407", Branch: "\uf418", Repo: repoIcon, Worktree: worktreeIcon }
    const LinkLine = (props: { label: keyof typeof linkIcons; text: string; onClick: () => void; fg?: string }) => {
      const [hover, setHover] = createSignal(false)
      return (
        <box flexDirection="row" height={1} onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)} onMouseUp={() => props.onClick()}>
          <text width={3} flexShrink={0} fg={c.faint()}>{linkIcons[props.label]}</text>
          <text fg={hover() ? c.text() : props.fg ?? c.muted()}>{cut(props.text, PANEL_TEXT - 3)}</text>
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
    ctx.ui.slot({
      append: "sidebar.content",
      render: (input: { sessionID: string }) => {
        setPanelCount(n => n + 1)
        onCleanup(() => setPanelCount(n => n - 1))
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
        const [hardware, setHardware] = createSignal<Awaited<ReturnType<typeof readHardware>>>()
        const refreshHardware = () => void readHardware().then(setHardware)
        refreshHardware()
        const hardwareTimer = setInterval(refreshHardware, HARDWARE_MS)
        onCleanup(() => clearInterval(hardwareTimer))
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
            const messages = reviewTexts(id)
            const reviews = await sessionReviews(loc.directory, g, [...messages, texts.title, ...texts.messages])
            const ticket = linearTicket(g.branch, g.reviews[0]?.title, texts.title, ...texts.messages, ...reviews.map(r => r.title))
            if (root() === id) setLinks({ root: id, ticket, reviews, branch: g.branch, remote: g.remote })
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
        const tokenLine = (label: string, tokens: number) => {
          const value = fmt(tokens)
          const room = PANEL_TEXT - value.length
          return cut(label, room - 1).padEnd(room) + value
        }
        const totalLine = (label: string, u: Pick<Usage, "input" | "output" | "cost">) =>
          tokenLine(u.cost > 0 ? `${label}  $${u.cost.toFixed(2)}` : label, u.input + u.output)
        const sessionDetail = (u: Usage) => {
          const metrics = [`↑ ${fmt(u.input)}`, `↓ ${fmt(u.output)}`, `↻ ${fmt(u.cacheRead)}`]
          const line = metrics.join("  ")
          return line.length <= PANEL_TEXT ? line : metrics.join(" ")
        }
        const count = poll(() => subagentCount(root()), 2000)
        const [overSubs, setOverSubs] = createSignal(false)
        const live = (meters?: Meter[]) => meters?.filter((m) => m.reset > limitsNow()) ?? []
        const limitRows = (provider: string, meters: () => Meter[] | undefined) => (
          <For each={live(meters())} fallback={<text fg={c.faint()}>{provider + (meters() ? " unavailable" : " loading…")}</text>}>
            {(m) => <text fg={m.left <= 10 ? c.attention() : m.left <= 25 ? c.busy() : c.muted()}>{limitLine(provider, m)}</text>}
          </For>
        )
        const chooseSub = async () => {
          const groups = Map.groupBy(subagents(root()), workerMark)
          const order = ["!", "●", "✗", "✓", "■", "·"]
          const sorted = order.flatMap((mark) => {
            const rows = groups.get(mark) ?? []
            return mark === "!" || mark === "●" ? rows : rows.sort((a, b) => b.idleAt - a.idleAt)
          })
          if (!sorted.length) return count.refresh()
          const sessionID = await ctx.ui.dialog.select({
            title: "Subagents",
            options: sorted.map((s) => ({
              title: `${workerMark(s)} ${s.title || "Subagent"}`,
              value: s.id,
              description: s.id === input.sessionID ? "Current" : s.agent,
            })),
          })
          if (sessionID) ctx.ui.router.navigate({ type: "session", sessionID })
        }
        const here = poll(() => sessionLocation(input.sessionID))
        return (
          <box flexDirection="column" ref={(el: any) => { self = el; setTimeout(() => hideTitle(el), 0) }}>
            <Show when={here().value || L().ticket || L().reviews?.length || showBranch() || L().remote}>
              <text fg={c.text()} attributes={1}>
                Session
              </text>
              <Show when={L().ticket}>
                <LinkLine label="Linear" text={L().ticket + " ↗"} onClick={() => openUrl(linearUrl(L().ticket!))} />
              </Show>
              <For each={L().reviews}>
                {(review) => <LinkLine label={review.kind === "mr" ? "MR" : "PR"} text={reviewText(review)} onClick={() => openUrl(review.url)} />}
              </For>
              <Show when={showBranch()}>
                <LinkLine label="Branch" text={showBranch()! + " ↗"} onClick={() => openUrl(branchUrl(L().remote!, showBranch()!))} />
              </Show>
              <Show when={here().value}>
                {(location) => (
                  <>
                    <box flexDirection="row" height={1}>
                      <LinkLine label="Repo" text={cut(basename(location().project), PANEL_TEXT - (L().remote ? 5 : 3))} onClick={() => openFolder(location().project)} />
                      <Show when={L().remote}>
                        {(remote) => <text fg={c.accent()} onMouseUp={() => openUrl(remote().web)}>{" ↗"}</text>}
                      </Show>
                    </box>
                    <Show when={location().directory !== location().project}>
                      <LinkLine label="Worktree" text={basename(location().directory)} onClick={() => openFolder(location().directory)} />
                    </Show>
                  </>
                )}
              </Show>
              <text> </text>
            </Show>
            <Show when={shortcutRows().length > 0}>
              <text fg={c.text()} attributes={1}>Diff</text>
              <ReviewShortcuts compact />
              <text> </text>
            </Show>
            <box height={1} onMouseOver={() => setOverSubs(true)} onMouseOut={() => setOverSubs(false)}
              onMouseUp={(e: any) => { if (e.button === 0 && count().value) void chooseSub() }}>
              <text fg={overSubs() && count().value ? c.accent() : c.text()} attributes={1}>{`Subagents (${count().value ?? "—"})`}</text>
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
                  <text fg={c.muted()}>{totalLine("Session", s().tree)}</text>
                  <text fg={c.faint()}>{sessionDetail(s().tree)}</text>
                  <text> </text>
                  <text fg={c.muted()}>{totalLine("Today", s().today)}</text>
                  <For each={s().models}>
                    {(m) => <text fg={c.faint()}>{tokenLine(usageLabel(m.model), m.tokens)}</text>}
                  </For>
                </box>
              )}
            </Show>
            <text> </text>
            <text fg={c.text()} attributes={1}>Account limits</text>
            {limitRows("Codex", codex)}
            {limitRows("Claude", () => claude()?.meters ?? [])}
            <Show when={claude() && live(claude()?.meters).length}>
              <text fg={c.faint()}>{"Claude updated " + ago(claude()!.at, limitsNow())}</text>
            </Show>
            <Show when={hardware()}>
              {(h) => (
                <box flexDirection="column" marginTop={1}>
                  <text fg={c.text()} attributes={1}>Hardware</text>
                  <text fg={c.muted()}>{`CPU ${h().cpu}  RAM ${h().ram}`}</text>
                  <text fg={c.muted()}>{`Disk ${h().disk}`}</text>
                </box>
              )}
            </Show>
          </box>
        )
      },
    })

    // ---- Conversation actions above the prompt -----------------------------
    function ReviewShortcuts(props: { compact?: boolean }) {
      const launch = async (row: ReturnType<typeof reviewShortcuts>[number], app: ReviewApp) => {
        try {
          await openShortcut(row, app)
        } catch (e: any) {
          toast(`Could not open ${app}: ${e?.message ?? e}`, "error")
        }
      }
      return (
        <For each={shortcutRows()}>{(row, index) => {
          const [showDirectory, setShowDirectory] = createSignal(false)
          return (
          <box flexDirection="row" height={1} columnGap={1}>
            <text width={props.compact ? PANEL_TEXT - 12 : 17} wrapMode="none" truncate selectable={false}
              fg={showDirectory() ? c.accent() : props.compact ? c.muted() : c.text()}
              onMouseOver={() => setShowDirectory(true)} onMouseOut={() => setShowDirectory(false)}
              onMouseUp={(e: any) => { if (e.button === 0) openFolder(row.directory) }}>
              {showDirectory() ? basename(row.directory) || row.directory : labels()[index()]}
            </text>
            <For each={row.apps}>{app => {
              const [over, setOver] = createSignal(false)
              return (
                <text selectable={false} flexShrink={0} fg={c.accent()} bg={over() ? c.selected() : c.bg()}
                  onMouseOver={() => setOver(true)} onMouseOut={() => setOver(false)}
                  onMouseUp={(e: any) => { if (e.button === 0) void launch(row, app) }}>
                  {props.compact ? app.slice(0, 3) : ` ${app} `}
                </text>
              )
            }}</For>
          </box>
          )
        }}</For>
      )
    }
    ctx.ui.slot({
      append: "session.composer.top",
      render: () => {
        const [hover, setHover] = createSignal(false)
        const pending = () => acting().get(currentSession() ?? "")
        return (
          <>
          <ReviewShortcuts />
          <box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={2}>
            <For each={["review", "diff", "clean", "delete"] as const}>
              {(action) => {
                const [over, setOver] = createSignal(false)
                const label = { review: "Astra sub-review", diff: "Review diff", clean: "Clean up", delete: "Delete session" }[action]
                const progress = { review: "Starting…", diff: "", clean: "Cleaning", delete: "Deleting…" }[action]
                const active = () => pending()?.action === action
                const caption = () => active() ? (pending()?.checking ? "Checking" : progress).padEnd(label.length) : label
                const fill = () => over() ? c.selected() : c.bg()
                const width = label.length + (action === "diff" ? 7 : 4)
                let button: any
                // Quarter blocks add a thin edge while leaving the rest of each row clear.
                return (
                  <box
                    ref={(el: any) => (button = el)}
                    width={width}
                    height={3}
                    onMouseOver={() => setOver(true)}
                    onMouseOut={() => setOver(false)}
                    onMouseUp={(e: any) => {
                      if (e.button !== 0) return
                      if (action === "diff" && e.x >= button.x + width - 5) void externalReview()
                      else if (action === "diff") ctx.keymap.dispatch("diff.open")
                      else void sessionAction(currentSession(), action)
                    }}
                  >
                    <text selectable={false} fg={fill()}>{"▂".repeat(width)}</text>
                    <text selectable={false} bg={fill()} attributes={1} fg={pending() && !active() ? c.faint() : action === "delete" ? c.attention() : action === "review" || action === "diff" ? c.accent() : c.text()}>
                      {`  ${caption()}${action === "diff" ? "  ▾" : ""}  `}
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
          </>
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
      if (typeof stopQueue === "function") stopQueue()
      if (typeof stopReport === "function") stopReport()
      if (typeof stopCommands === "function") stopCommands()
      if (typeof stopListen === "function") stopListen()
      rmSync(file, { force: true })
    }
  },
})
