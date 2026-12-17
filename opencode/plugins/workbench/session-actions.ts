import { execFile } from "node:child_process"
import { lstat, realpath, unlink } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"
import { cleanupFamily, DB_PATH, otherSessionUses, sessionArtifacts, sessionLocation } from "./db"

const run = promisify(execFile)
const data = dirname(DB_PATH)
type Member = ReturnType<typeof cleanupFamily>[number]

// A separate directory can also be a subfolder, a manually created checkout,
// or a worktree shared with another conversation. None of those are ours.
async function worktree(client: any, member: Member, ids: string[]) {
  const { directory, project, projectID } = member
  if (directory === project || !project || project === "/" || !/^[a-z0-9_-]+$/i.test(projectID)) return
  const bucket = dirname(directory)
  if (dirname(bucket) !== join(data, "worktree") || !/^[a-f0-9]{6}$/.test(basename(bucket))) return
  if (otherSessionUses(directory, ids)) return
  const saved = await client.worktree.list({ projectID })
  if (!saved.some((w: any) => w.directory === directory && w.strategy === "git")) return
  if ((await realpath(directory).catch(() => undefined)) !== directory) return
  const git = async (...args: string[]) => (await run("/usr/bin/git", args, { cwd: directory, timeout: 10000 })).stdout
  const checkouts = await git("worktree", "list", "--porcelain", "-z")
  if (!checkouts.startsWith(`worktree ${project}\0`) || !checkouts.includes(`\0worktree ${directory}\0`)) return
  const head = (await git("rev-parse", "HEAD")).trim()
  const status = await git("status", "--porcelain", "--untracked-files=normal", "--ignored=matching")
  return { directory, project, projectID, head, status }
}

async function planCleanup(client: any, id: string) {
  const family = cleanupFamily(id)
  const selected = family.find((s) => s.id === id)
  if (!selected) throw new Error("Session no longer exists")
  const live = await client.session.get({ sessionID: id })
  if (live.projectID !== selected.projectID || live.location?.directory !== selected.directory) {
    throw new Error("The server and local session directories differ. Refresh before cleaning up.")
  }
  if (family.some((s) => s.busy)) throw new Error("Wait for this session and its children to finish or stop them first.")
  const ids = family.map((s) => s.id)
  const folders = new Map(family.map((s) => [s.directory, s]))
  const trees = []
  const files = new Set<string>()
  for (const member of folders.values()) {
    const tree = await worktree(client, member, ids)
    if (tree) trees.push(tree)
  }
  for (const { shell, output, projectID } of sessionArtifacts(ids)) {
    if (output && dirname(output) === join(data, "tool-output") && /^tool_[a-z0-9]+$/i.test(basename(output))) files.add(output)
    if (shell && /^sh_[a-z0-9]+$/i.test(shell) && /^[a-z0-9_-]+$/i.test(projectID)) {
      files.add(join(data, "shell", projectID, `${shell}.out`))
    }
  }
  for (const file of files) {
    if (!(await lstat(file).catch(() => undefined))?.isFile()) files.delete(file)
  }
  return { ids, title: selected.title || "New session", trees, files: [...files].sort() }
}

export async function cleanupSession(ctx: any, id: string, remove: boolean) {
  const { client, ui } = ctx
  const plan = await planCleanup(client, id)
  const { ids, title, trees, files } = plan
  const action = remove ? "Delete session" : "Clean up"
  const message = [
    remove ? `Delete this conversation${ids.length > 1 ? ` and ${ids.length - 1} child session(s)` : ""}?` : "Keep the conversation. Move sessions from removed worktrees to their main checkouts.",
    ...trees.map((tree) => {
      const changes = tree.status.trimEnd().split("\n").filter(Boolean)
      const preview = changes.slice(0, 4).join("\n")
      return `Remove ${tree.directory} (${tree.head.slice(0, 8)}) and ALL files, including uncommitted and ignored files.` +
        (changes.length ? `\n${preview}${changes.length > 4 ? `\n… and ${changes.length - 4} more` : ""}` : "")
    }),
    trees.length ? "" : "No private managed worktree to remove. Keep the checkout.",
    `Remove ${files.length} session output file(s). This cannot be undone.`,
  ].filter(Boolean).join("\n\n")
  if (!trees.length && !files.length && !remove) {
    ui.toast.show({ message: "Nothing to clean up. Main and shared checkouts are kept." })
    return
  }
  const confirmed = await ui.dialog.confirm({ title: `${action}: ${title}`, message, label: { confirm: action, cancel: "Cancel" } })
  if (!confirmed) return

  // Recheck ownership, children, activity and Git state after the dialog.
  if (JSON.stringify(await planCleanup(client, id)) !== JSON.stringify(plan)) {
    throw new Error("Session or worktree changed. Review cleanup again.")
  }
  for (const { directory, projectID, project, status } of trees) {
    const moved: string[] = []
    try {
      for (const member of cleanupFamily(id)) {
        // Moving a parent also moves its children in the same directory.
        if (member.directory !== directory || sessionLocation(member.id)?.directory !== directory) continue
        await client.session.move({ sessionID: member.id, directory: project })
        moved.push(member.id)
      }
      if (otherSessionUses(directory, [])) throw new Error("Another session still uses this worktree.")
      await client.worktree.remove({ projectID, directory, force: Boolean(status) })
    } catch (err) {
      if (await realpath(directory).catch(() => undefined)) {
        for (const sessionID of moved) await client.session.move({ sessionID, directory })
      }
      throw err
    }
  }
  for (const file of files) {
    try {
      await unlink(file)
    } catch (err: any) {
      if (err.code !== "ENOENT") throw err
    }
  }
  if (remove) {
    await client.session.remove({ sessionID: id })
    const viewing = ids.includes(ui.router.current()?.sessionID)
    for (const sessionID of ids) ui.tabs.close?.(sessionID)
    if (viewing) ui.router.navigate({ type: "home" })
  }
  ui.toast.show({ message: `${remove ? "Deleted" : "Cleaned up"} "${title}"` })
}

export async function reviewWithAstra(client: any, parentID: string) {
  const child = await client.session.create({
    parentID,
    title: "Astra · Sub-review",
    agent: "general",
    model: { providerID: "openai", id: "gpt-6.3-astra" },
  })
  await client.session.prompt({
    sessionID: child.id,
    text: "Independently review the current worktree against the merge base with the repository's default branch. Include staged, unstaged and relevant untracked changes. If the diff is empty, say so. Read only: do not edit, commit, push or post comments. Report concrete regressions with severity, file:line, reproduction evidence and a suggested fix. If none, say so and note any testing gaps.",
  })
}
