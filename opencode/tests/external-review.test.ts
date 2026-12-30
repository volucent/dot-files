import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { readAliases, repoLabels, repoNames, reviewOptions, reviewScript, reviewShortcuts, reviewTargets } from "../plugins/workbench/external-review"

test("aliases follow the remote across clones and stay lowercase after config edits", async () => {
  const project = mkdtempSync(join(tmpdir(), "api-clone-"))
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: project, stdio: "pipe" })
    git("init", "-q")
    git("remote", "add", "origin", "git@example.org:team/Finance-Platform-API.git")
    const rows = [{ project, directory: "/silent-canyon" }]
    const names = await repoNames(rows)
    const file = pathToFileURL(join(project, "workbench.json"))
    writeFileSync(file, '{"repoAliases":{"finance-platform-api":"FP API"}}')
    expect(repoLabels(rows, names, readAliases(file))).toEqual(["fp api"])
    writeFileSync(file, '{"repoAliases":{"finance-platform-api":"New Label"}}')
    expect(repoLabels(rows, names, readAliases(file))).toEqual(["new label"])
    expect(repoLabels([...rows, { project, directory: "/other" }], names, readAliases(file))).toEqual(["new label 1", "new label 2"])
    expect(repoLabels(rows, names)).toEqual(["finance platform api"])
  } finally {
    rmSync(project, { recursive: true, force: true })
  }
})

test("all chats expose app shortcuts once per worktree, current first", () => {
  const api = { project: "/api-clone-1", directory: "/silent-canyon" }
  const ui = { project: "/finance-platform-ui", directory: "/fp447-ui" }
  const mobile = { project: "/finance-platform-mobile", directory: "/fp447-mobile" }
  expect(reviewShortcuts([])).toEqual([])
  expect(reviewShortcuts([api, api])).toEqual([{ ...api, apps: ["Ghostty", "Terminal", "Zed"] }])
  const folder = { project: "/notes", directory: "/notes" }
  expect(reviewShortcuts([folder])).toEqual([{ ...folder, apps: ["Ghostty", "Terminal", "Zed"] }])
  expect(reviewShortcuts([api, ui, mobile], mobile.directory).map(r => r.directory))
    .toEqual([mobile.directory, api.directory, ui.directory])
  const rows = reviewShortcuts([api, api, ui, mobile, ui])
  expect(rows.map(r => r.directory)).toEqual([api.directory, ui.directory, mobile.directory])
  for (const row of rows) expect(row.apps).toEqual(["Ghostty", "Terminal", "Zed"])
})

test("external review uses each checkout's base and only committed changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-review-test-"))
  try {
    const family = ["API", "Mobile's $(echo test)"].map((name, i) => {
      const directory = join(root, name)
      mkdirSync(directory)
      const git = (...args: string[]) => execFileSync("git", [
        "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
        "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args,
      ], { cwd: directory, stdio: "pipe" })
      git("init", "-b", "feature")
      git("commit", "--allow-empty", "-m", "base")
      const ref = "refs/remotes/origin/" + (i ? "develop" : "master")
      git("update-ref", ref, "HEAD")
      git("symbolic-ref", "refs/remotes/origin/HEAD", ref)
      writeFileSync(join(directory, "change"), name + "\n")
      git("add", "change")
      git("commit", "-m", "change")
      writeFileSync(join(directory, "change"), "uncommitted\n")
      return { project: directory, directory }
    })
    const targets = await reviewTargets([...family, family[0], { project: root, directory: join(root, "deleted") }])
    expect(targets.map(t => t.base)).toEqual(["origin/master", "origin/develop"])
    expect(reviewOptions(targets).map(o => o.value.app)).toEqual(["Ghostty", "Terminal", "Zed", "Ghostty", "Terminal", "Zed"])
    const pager = join(root, "fake delta")
    writeFileSync(pager, '#!/bin/bash\n[[ "$1" == --paging=always ]] && cat\n', { mode: 0o700 })
    const folder = mkdtempSync(join(root, "launch-"))
    const script = join(folder, "Review.command")
    writeFileSync(script, reviewScript(targets[1], pager).replace("exec /bin/zsh -l", "exit"))
    const output = execFileSync("/bin/bash", [script], { encoding: "utf8" })
    expect(output).toContain("+Mobile's $(echo test)")
    expect(output).not.toContain("uncommitted")
    expect(await Bun.file(script).exists()).toBe(false)
    execFileSync("git", ["update-ref", "refs/remotes/origin/master", "HEAD"], { cwd: targets[0].directory })
    const empty = join(mkdtempSync(join(root, "empty-")), "Review.command")
    writeFileSync(empty, reviewScript(targets[0], pager).replace("exec /bin/zsh -l", "exit"))
    const message = execFileSync("/bin/bash", [empty], { encoding: "utf8" })
    expect(message).toContain("No committed changes vs origin/master")
    expect(message).not.toContain("uncommitted")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
