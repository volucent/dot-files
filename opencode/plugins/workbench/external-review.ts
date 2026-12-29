import { execFile } from "node:child_process"
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)
type Checkout = { directory: string; project: string }
export type ReviewTarget = Checkout & { base: string; branch: string }
const apps = ["Ghostty", "Terminal", "Zed"] as const
export type ReviewApp = typeof apps[number]

// Keep the composer cheap: resolve Git refs only when a shortcut is clicked.
export function reviewShortcuts(family: Checkout[], current?: string) {
  const unique = new Map(family.map(s => [s.directory, s]))
  const rows = Array.from(unique.values(), ({ directory, project }) => ({ directory, project, apps }))
  const active = rows.findIndex(row => row.directory === current)
  if (active > 0) rows.unshift(...rows.splice(active, 1))
  return rows
}

async function git(cwd: string, ...args: string[]) {
  try {
    return (await run("git", args, { cwd, timeout: 3000 })).stdout.trim()
  } catch {
    return ""
  }
}

// Only offer actual session worktrees. A branch listed by a sibling checkout
// may belong to a different task, even when its name matches exactly.
export async function reviewTargets(family: Checkout[]): Promise<ReviewTarget[]> {
  const seen = new Set<string>()
  const targets: ReviewTarget[] = []
  for (const { directory, project } of new Map(family.map(s => [s.directory, s])).values()) {
    const root = await git(directory, "rev-parse", "--show-toplevel")
    if (!root || seen.has(root)) continue
    seen.add(root)
    const branch = await git(root, "branch", "--show-current") || "HEAD"
    let base = await git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    if (!base) {
      for (const ref of ["origin/master", "origin/main", "origin/develop", "master", "main", "develop"]) {
        if (await git(root, "rev-parse", "--verify", `${ref}^{commit}`)) {
          base = ref
          break
        }
      }
    }
    targets.push({ directory: root, project, branch, base })
  }
  return targets
}

export function reviewOptions(targets: ReviewTarget[]) {
  return targets.flatMap(target => apps.map(app => ({
    category: [...new Set([basename(target.project), basename(target.directory)])].join(" · "),
    title: `Open ${app}`,
    description: app === "Zed" ? "Worktree" : target.base ? `Delta · vs ${target.base}` : "No base branch",
    disabled: app !== "Zed" && !target.base,
    value: { app, target },
  })))
}

const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"

// Terminal.app accepts executable .command files, but has no -e flag.
// Both terminals run the same single-use Bash script, then leave a shell.
export function reviewScript(target: ReviewTarget, delta: string) {
  return `#!/bin/bash
/bin/rm -f -- "$0"
/bin/rmdir "$(/usr/bin/dirname "$0")"
cd -- ${quote(target.directory)} || exit 1
printf '%s\\n' ${quote(`${target.branch} · vs ${target.base}`)}
git --no-pager diff --no-ext-diff --no-textconv ${quote(target.base + "...HEAD")} -- | ${quote(delta)} --paging=always
exec /bin/zsh -l
`
}

function openFolder(directory: string, app: ReviewApp) {
  const args = app === "Ghostty"
    ? ["-na", "Ghostty", "--args", `--working-directory=${directory}`]
    : ["-a", app, directory]
  return run("/usr/bin/open", args, { timeout: 8000 })
}

export async function openShortcut(row: Checkout, app: ReviewApp) {
  if (!(await stat(row.directory)).isDirectory()) throw new Error(`Folder unavailable: ${row.directory}`)
  if (app === "Zed") return openFolder(row.directory, app)
  const [target] = await reviewTargets([row])
  return target?.base ? openReview({ app, target }) : openFolder(row.directory, app)
}

export async function openReview({ app, target }: { app: ReviewApp; target: ReviewTarget }) {
  if (app === "Zed") return openFolder(target.directory, app)
  const delta = Bun.which("delta")
  if (!delta) throw new Error("Delta is missing from PATH")
  if (!target.base || !(await git(target.directory, "merge-base", target.base, "HEAD"))) {
    throw new Error(`No common base with ${target.base || "the default branch"}`)
  }
  const folder = await mkdtemp(join(tmpdir(), "workbench-review-"))
  const script = join(folder, "Review.command")
  try {
    await writeFile(script, reviewScript(target, delta), { mode: 0o700 })
    const args = app === "Ghostty"
      ? ["-na", "Ghostty", "--args", "-e", "/bin/bash", script]
      : ["-a", "Terminal", script]
    await run("/usr/bin/open", args, { timeout: 8000 })
  } catch (error) {
    await rm(folder, { recursive: true, force: true })
    throw error
  }
}
