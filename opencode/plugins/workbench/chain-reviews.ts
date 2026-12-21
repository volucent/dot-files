import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const FILE = join(homedir(), "Library/Application Support/chain-reviewer/reviews.sqlite")

type Finding = {
  severity: string
  location: string
  claim: string
  scenario: string
  reason: string
}

export type ChainReview = {
  url: string
  revision: string
  project: string
  number: string
  findings: Finding[]
}

export function reportTitle(report: ChainReview) {
  const count = report.findings.length
  return `MR !${report.number} · ${count} finding${count === 1 ? "" : "s"}`
}

// Match `chain-reviewer inbox`: only settled jobs and the final pass's kept
// findings. The daemon also records clean reviews with an empty final pass.
export function readChainReviews(path = FILE): ChainReview[] {
  if (!existsSync(path)) return []
  const db = new Database(path, { readonly: true })
  try {
    const rows = db.query(`
      select url, revision, json_extract(passes, '$[#-1]') as final
      from jobs where status = 'ready' order by rowid desc
    `).all() as { url: string; revision: string; final: string }[]
    const reports: ChainReview[] = []
    for (const row of rows) {
      const url = URL.parse(row.url)
      const match = url?.pathname.match(/\/([^/]+)\/-\/merge_requests\/(\d+)\/?$/)
      if (!url || url.protocol !== "https:" || url.username || url.password || !match || !row.revision) continue
      const final = JSON.parse(row.final)
      if (!Array.isArray(final)) continue
      const findings = final.filter((item) => item.verdict === "keep")
      reports.push({ url: url.href, revision: row.revision, project: match[1], number: match[2], findings })
    }
    return reports
  } finally {
    db.close()
  }
}
