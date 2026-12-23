// Links for a session: its Linear ticket and its GitLab/GitHub branch and
// merge request. Uses only git, glab and gh as already installed and signed
// in; every call runs in the background with a timeout, never on the UI thread.
// Plain module: only the plugin's entry file can import solid-js.
import { execFile, spawn } from "node:child_process"
import { realpath, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { extname, isAbsolute, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// Linear: the workspace in issue URLs, and the team keys a ticket id can have.
export const LINEAR_WORKSPACE = "trendinc"
export const LINEAR_TEAMS = ["FP", "TRU", "BE", "TRE"]

export type Remote = { kind: "gitlab" | "github"; host: string; path: string; web: string }
export type Review = {
  kind: "mr" | "pr"; number: number; url: string; state?: string; draft?: boolean; title?: string
  sourceRef?: string
  targetRef?: string
}
export type GitInfo = { branch: string; remote?: Remote; reviews: Review[] }

function run(cmd: string, args: string[], cwd: string, timeout = 8000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, env: { ...process.env, NO_COLOR: "1", GLAB_NO_PROMPT: "1", GH_PROMPT_DISABLED: "1" } }, (err, stdout) =>
      resolve(err ? "" : String(stdout).trim()),
    )
  })
}

// git@host:group/repo.git, ssh://git@host/group/repo.git or https://host/group/repo(.git)
export function parseRemote(url: string): Remote | undefined {
  const m = url.match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i)
  if (!m) return undefined
  const [, host, path] = m
  return { kind: host === "github.com" ? "github" : "gitlab", host, path, web: `https://${host}/${path}` }
}

export function branchUrl(r: Remote, branch: string): string {
  const b = branch.split("/").map(encodeURIComponent).join("/")
  return r.kind === "github" ? `${r.web}/tree/${b}` : `${r.web}/-/tree/${b}`
}

export function reviewUrl(r: Remote, number: number): string {
  return r.kind === "github" ? `${r.web}/pull/${number}` : `${r.web}/-/merge_requests/${number}`
}

const DEFAULT_BRANCHES = new Set(["main", "master", "develop", "dev", "trunk"])

function gitlabReview(mr: any): Review {
  // Branch names alone can collide across forks.
  const ref = (project: number, branch: string) => project && branch ? `${project}:${branch}` : undefined
  return {
    kind: "mr", number: mr.iid, url: mr.web_url, state: mr.state, draft: Boolean(mr.draft), title: mr.title,
    sourceRef: ref(mr.source_project_id, mr.source_branch),
    targetRef: ref(mr.target_project_id, mr.target_branch),
  }
}

async function findReviews(dir: string, remote: Remote, branch: string): Promise<Review[]> {
  if (!branch || DEFAULT_BRANCHES.has(branch)) return []
  try {
    if (remote.kind === "gitlab") {
      const out = await run("glab", ["mr", "list", "--source-branch", branch, "--all", "-F", "json", "-P", "100"], dir)
      const all = (JSON.parse(out || "[]") as any[]).map(gitlabReview)
      const open = all.filter((mr) => mr.state === "opened")
      return open.length ? open : all.slice(0, 1)
    }
    const out = await run("gh", ["pr", "list", "--head", branch, "--state", "all", "--json", "number,url,state,isDraft,title", "--limit", "5"], dir)
    const pr = (JSON.parse(out || "[]") as any[])[0]
    return pr ? [{ kind: "pr", number: pr.number, url: pr.url, state: String(pr.state).toLowerCase(), draft: Boolean(pr.isDraft), title: pr.title }] : []
  } catch {
    return []
  }
}

// Batch GitLab lookups across source branches; share requests across remounts.
const byNumbers = new Map<string, { at: number; value: Promise<Review[]> }>()
function reviewsByNumber(dir: string, remote: Remote, numbers: number[]): Promise<Review[]> {
  const key = `${remote.web}#${numbers.join(",")}`
  const hit = byNumbers.get(key)
  if (hit && Date.now() - hit.at < 300_000) return hit.value
  const value = (async (): Promise<Review[]> => {
    try {
      if (remote.kind === "gitlab") {
        const query = numbers.map(n => `iids[]=${n}`).join("&")
        const out = await run("glab", ["api", `projects/:fullpath/merge_requests?per_page=100&${query}`], dir)
        return (JSON.parse(out) as any[]).map(gitlabReview)
      }
      const [number] = numbers
      const pr = JSON.parse((await run("gh", ["pr", "view", String(number), "--json", "number,url,state,isDraft,title"], dir)) || "null")
      return pr ? [{ kind: "pr", number, url: pr.url, state: String(pr.state).toLowerCase(), draft: Boolean(pr.isDraft), title: pr.title }] : []
    } catch {
      return []
    }
  })()
  byNumbers.set(key, { at: Date.now(), value })
  return value
}

// Branch, remote and open MR/PR of a folder; cached per folder for a minute.
const cache = new Map<string, { at: number; value: Promise<GitInfo> }>()
export function gitInfo(dir: string): Promise<GitInfo> {
  const hit = cache.get(dir)
  if (hit && Date.now() - hit.at < 60_000) return hit.value
  const value = (async (): Promise<GitInfo> => {
    const [branch, url] = await Promise.all([run("git", ["branch", "--show-current"], dir, 3000), run("git", ["remote", "get-url", "origin"], dir, 3000)])
    const remote = url ? parseRemote(url) : undefined
    const reviews = remote ? await findReviews(dir, remote, branch) : []
    return { branch, remote, reviews }
  })()
  cache.set(dir, { at: Date.now(), value })
  return value
}

// A Linear ticket id (e.g. FP-634) from the first text that names one: a
// Linear URL anywhere wins, then a bare id with a known team key.
export function linearTicket(...texts: Array<string | undefined>): string | undefined {
  const url = new RegExp(`linear\\.app/${LINEAR_WORKSPACE}/issue/([A-Z]+-\\d+)`, "i")
  for (const t of texts) {
    const m = t?.match(url)
    if (m) return m[1].toUpperCase()
  }
  const id = new RegExp(`(?:^|[^A-Za-z0-9])((?:${LINEAR_TEAMS.join("|")})-\\d+)(?![0-9])`, "i")
  for (const t of texts) {
    const m = t?.match(id)
    if (m) return m[1].toUpperCase()
  }
  return undefined
}

export function linearUrl(ticket: string): string {
  return `https://linear.app/${LINEAR_WORKSPACE}/issue/${ticket}`
}

// An MR/PR number named in a session's own text: a URL to this repo's
// MR/PR, or "Merge request #1181" / "MR !1181" / "PR #12".
export function reviewNumber(remote: Remote | undefined, ...texts: Array<string | undefined>): number | undefined {
  if (remote) {
    const path = remote.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const url = new RegExp(`${remote.host.replace(/\./g, "\\.")}/${path}/(?:-/merge_requests|pull)/(\\d+)`)
    for (const t of texts) {
      const m = t?.match(url)
      if (m) return Number(m[1])
    }
  }
  for (const t of texts) {
    const m = t?.match(/\b(?:merge request|pull request|MR|PR)\s*[#!](\d+)/i)
    if (m) return Number(m[1])
  }
  return undefined
}

// Collect in mention order. A Markdown label such as [!42] may point at
// another project, so use its destination rather than interpreting it locally.
export function reviewNumbers(remote: Remote, texts: string[]): number[] {
  const numbers = new Set<number>()
  const gitlab = remote.kind === "gitlab"
  const prefix = remote.web + (gitlab ? "/-/merge_requests/" : "/pull/")
  const refs = gitlab
    ? /https?:\/\/[^\s<>()]+|(?<![\w/])!(\d+)\b|\b(?:merge request|MR)\s*#(\d+)\b/gi
    : /https?:\/\/[^\s<>()]+|\b(?:pull request|PR)\s*[#!](\d+)\b/gi
  for (const text of texts) {
    for (const m of text.replace(/\[[^\]\n]*\]\((https?:\/\/[^\s)]+)\)/gi, "$1").matchAll(refs)) {
      const digits = m[1] ?? m[2] ?? (m[0].startsWith(prefix) && m[0].slice(prefix.length).match(/^\d+\b/)?.[0])
      const n = Number(digits)
      if (Number.isSafeInteger(n) && n > 0) numbers.add(n)
    }
  }
  return [...numbers]
}

// Group stacks by first mention, with the MR to merge first at the top.
// Reused source branches are ambiguous, so only follow unique matches.
function stackOrder(rows: Review[]): Review[] {
  const sources = Map.groupBy(rows, r => r.sourceRef)
  const parent = new Map<Review, Review>()
  for (const row of rows) {
    const matches = row.targetRef && sources.get(row.targetRef)
    if (matches && matches.length === 1) parent.set(row, matches[0])
  }
  if (!parent.size) return rows
  const stacks: Review[][] = []
  const placed = new Map<Review, Review[]>()
  for (const row of rows) {
    const path = new Set<Review>()
    let base = row
    while (!placed.has(base) && parent.has(base)) {
      if (path.has(base)) return rows
      path.add(base)
      base = parent.get(base)!
    }
    let stack = placed.get(base)
    if (!stack) {
      stack = [base]
      stacks.push(stack)
      placed.set(base, stack)
    }
    for (const child of [...path].reverse()) {
      stack.push(child)
      placed.set(child, stack)
    }
  }
  return stacks.flat()
}

export async function sessionReviews(dir: string, git: GitInfo, texts: string[]): Promise<Review[]> {
  const { remote, reviews } = git
  if (!remote) return reviews
  const known = new Map(reviews.map(r => [r.number, r]))
  const named = reviewNumbers(remote, texts)
  const missing = named.filter(n => !known.has(n))
  const size = remote.kind === "gitlab" ? 100 : 1
  for (let i = 0; i < missing.length; i += size) {
    const rows = await reviewsByNumber(dir, remote, missing.slice(i, i + size))
    for (const row of rows) known.set(row.number, row)
  }
  const order = new Set([...named, ...reviews.map(r => r.number)])
  return stackOrder(Array.from(order, n => known.get(n)).filter((r): r is Review => !!r))
}

export function openUrl(url: string) {
  try {
    spawn("open", [url], { stdio: "ignore", detached: true }).unref()
  } catch {}
}

// Markdown targets belong to the displayed worktree, not the CLI's launch folder.
export function localPath(href: string, directory?: string): string | undefined {
  if (!href || /^(?:#|\?|\/\/)/.test(href)) return
  if (/^file:\/\//i.test(href)) return fileURLToPath(href)
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[^/]+:\d+(?::\d+)?$/.test(href)) return
  const path = decodeURIComponent(href.split(/[?#]/, 1)[0]).replace(/:\d+(?::\d+)?$/, "")
  if (path.startsWith("~/")) return resolve(homedir(), path.slice(2))
  if (isAbsolute(path)) return path
  if (!directory) throw new Error("No session directory for this link")
  return resolve(directory, path)
}

function macOpen(...args: string[]) {
  return new Promise<void>((ok, fail) => {
    execFile("/usr/bin/open", args, (err) => err ? fail(err) : ok())
  })
}

export async function openLocal(path: string) {
  const target = await realpath(path)
  const info = await stat(target)
  // Never launch an application or executable from a chat link.
  if (/\.(app|command|tool|workflow|action|pkg|mpkg|scpt|webloc|url)$/i.test(target)) return macOpen("-R", target)
  if (info.isDirectory()) return macOpen("-a", "Finder", target)
  if (!info.isFile() || (info.mode & 0o111) || !extname(target)) return macOpen("-R", target)
  return macOpen(target).catch(() => macOpen("-R", target))
}

// OpenCode 2.5 has no link-handler slot. Intercept only plain clicks on local
// links before the session's HTTP-only handler, and undo the hook on reload.
export function installFinderLinks(renderer: any, directory: () => string | undefined, report: (err: unknown) => void) {
  const send = renderer?.sendMouseEvent
  if (process.platform !== "darwin" || typeof send !== "function" || !renderer.getLinkAt || !renderer.getSelection) return
  const dispatch = (target: unknown, event: any) => {
    const { type, button, isDragging, modifiers, x, y } = event
    if (type === "up" && button === 0 && isDragging && !modifiers.ctrl && !modifiers.alt && !modifiers.shift) {
      const selection = renderer.getSelection()
      const href = selection?.isStart && selection.behavior === "cell" && renderer.getLinkAt(x, y)
      if (href && !/^https?:/i.test(href)) {
        try {
          const path = localPath(href, directory())
          if (path) {
            void openLocal(path).catch(report)
            return
          }
        } catch (err) {
          report(err)
          return
        }
      }
    }
    return send.call(renderer, target, event)
  }
  renderer.sendMouseEvent = dispatch
  return () => {
    if (renderer.sendMouseEvent === dispatch) renderer.sendMouseEvent = send
  }
}
