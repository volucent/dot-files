// Titles for review sessions. When a session's first message asks for a
// review of a merge request or pull request (says "review" and links it, or
// names it as "MR !1181"), the title becomes "<ticket> review · <author>"
// (first five characters of the author's name),
// with the MR/PR number standing in when there is no Linear ticket.
// opencode's own title model drops its result when a session is renamed
// while it works, so this title stays.
// Plain module: only the plugin's entry file can import solid-js.
import { execFile } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { gitInfo, linearTicket, reviewNumber, type Remote } from "./links"

type Link = { kind: "mr" | "pr"; web: string; number: number }
type Details = { kind: "mr" | "pr"; number: number; title: string; branch: string; body: string; author: string }

function run(cmd: string, args: string[], timeout = 10000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd: homedir(), timeout, env: { ...process.env, NO_COLOR: "1", GLAB_NO_PROMPT: "1", GH_PROMPT_DISABLED: "1" } }, (err, stdout) =>
      resolve(err ? "" : String(stdout).trim()),
    )
  })
}

// The first MR/PR link in a text, on any GitLab host or GitHub.
export function reviewLink(text: string): Link | undefined {
  const gitlab = text.match(/https?:\/\/([^/\s]+)\/([^\s]+?)\/-\/merge_requests\/(\d+)/)
  const github = text.match(/https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/)
  const first = [gitlab, github].filter(Boolean).sort((a, b) => a!.index! - b!.index!)[0]
  if (!first) return undefined
  if (first === gitlab) return { kind: "mr", web: `https://${gitlab![1]}/${gitlab![2]}`, number: Number(gitlab![3]) }
  return { kind: "pr", web: `https://github.com/${github![1]}`, number: Number(github![2]) }
}

async function details(link: Link): Promise<Details | undefined> {
  try {
    if (link.kind === "mr") {
      const mr = JSON.parse((await run("glab", ["mr", "view", String(link.number), "-R", link.web, "-F", "json"])) || "null")
      if (!mr) return undefined
      return { kind: "mr", number: link.number, title: mr.title ?? "", branch: mr.source_branch ?? "", body: mr.description ?? "", author: mr.author?.name || mr.author?.username || "" }
    }
    const pr = JSON.parse((await run("gh", ["pr", "view", `${link.web}/pull/${link.number}`, "--json", "title,headRefName,body,author"])) || "null")
    if (!pr) return undefined
    return { kind: "pr", number: link.number, title: pr.title ?? "", branch: pr.headRefName ?? "", body: pr.body ?? "", author: pr.author?.name || pr.author?.login || "" }
  } catch {
    return undefined
  }
}

// The title for a session whose first message is `text`, run in `dir`;
// undefined when it is not a review of one MR/PR.
export async function reviewTitle(text: string, dir: string): Promise<string | undefined> {
  if (!/\breview/i.test(text)) return undefined
  let link = reviewLink(text)
  if (!link) {
    // "review MR !1181" without a link: that number in the session's own repo.
    const remote: Remote | undefined = (await gitInfo(dir)).remote
    const n = reviewNumber(remote, text)
    if (!remote || !n) return undefined
    link = { kind: remote.kind === "github" ? "pr" : "mr", web: remote.web, number: n }
  }
  const d = await details(link)
  const ticket = linearTicket(d?.branch, d?.title, d?.body, text)
  const name = ticket ?? (link.kind === "mr" ? `!${link.number}` : `PR #${link.number}`)
  // The author's name cut to its first five characters ("Pasha Oakes" → "Pasha").
  const author = d?.author.slice(0, 5).trim()
  return author ? `${name} review · ${author}` : `${name} review`
}

// Sessions already looked at, so a title is set once and a rename by hand
// stays: ~/.local/state/opencode-workbench/titled.json, oldest dropped past 500.
const FILE = join(homedir(), ".local/state/opencode-workbench/titled.json")

export function loadTitled(): string[] {
  try {
    const list = JSON.parse(readFileSync(FILE, "utf8"))
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : []
  } catch {
    return []
  }
}

export function markTitled(id: string) {
  const list = loadTitled().filter((x) => x !== id)
  list.push(id)
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(FILE, JSON.stringify(list.slice(-500)) + "\n")
}
