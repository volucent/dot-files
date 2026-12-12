#!/usr/bin/env python3
"""Suggest opencode shell allowlist entries from the commands agents actually ran.

Reads opencode's own database (read-only), splits each shell command into its
simple commands (quote- and heredoc-aware), reduces each to a pattern such as
`git log *`, drops patterns the config already allows, and ranks the rest by
how often they ran. Each pattern gets a safety label:

  read-only  only reads state: safe to allow
  checks     runs project tooling (tests, type-check, lint) without editing files
  writes     changes local files or git state: keep asking, or allow per project
  risky      pushes, deletes, runs arbitrary code or talks to remote systems

Usage: allow-suggest.py [--days N] [--top N] [--json]
Standard library only.
"""
import argparse
import json
import os
import re
import shlex
import sqlite3
import time
from collections import Counter, defaultdict

DB = os.environ.get("OPENCODE_DB", os.path.expanduser("~/.local/share/opencode/opencode.db"))
CONFIG = os.path.expanduser("~/.config/opencode/opencode.jsonc")

# How many words a tool's pattern keeps: `git log *` (2), `glab mr view *` (3).
DEPTH = {
    "git": 2, "kubectl": 2, "docker": 2, "brew": 2, "cargo": 2, "go": 2, "mise": 2, "pass": 2,
    "opencode": 2, "helm": 2, "prisma": 2, "make": 2, "pip": 2, "uv": 2, "npx": 2,
    "gh": 3, "glab": 3, "aws": 3,
    "npm": 3, "pnpm": 3, "yarn": 3, "bun": 3,  # npm run <script>
}
# Flags that pick the behaviour, so they stay in the pattern.
KEEP_FLAGS = {"bash -n", "sh -n", "zsh -n", "command -v", "npx prettier --check", "git branch --show-current"}

# Longest matching prefix wins. Anything unmatched is "writes".
RULES = [
    ("read-only", """
        ls cat head tail wc grep rg find fd awk jq pwd echo printf which file stat du df date tree diff
        sort uniq cut tr basename dirname realpath readlink printenv true test nl column comm sha256sum
        shasum md5 xxd hexdump uname whoami id less sleep
        bash~-n sh~-n zsh~-n command~-v
        git~status git~diff git~log git~show git~rev-parse git~ls-files git~blame git~grep git~merge-base
        git~describe git~shortlog git~rev-list git~cat-file git~reflog git~name-rev git~branch~--show-current
        kubectl~get kubectl~describe kubectl~logs kubectl~top kubectl~explain kubectl~version
        kubectl~api-resources
        gh~pr~view gh~pr~list gh~pr~diff gh~pr~checks gh~pr~status gh~issue~view gh~issue~list
        gh~run~view gh~run~list gh~repo~view gh~search
        glab~mr~view glab~mr~list glab~mr~diff glab~issue~view glab~issue~list glab~ci~view
        glab~ci~status glab~ci~list
        brew~list brew~info brew~search mise~ls mise~current pass~ls helm~list helm~get helm~status
        npx~prettier~--check opencode~models
    """),
    ("checks", """
        npx~tsc npx~eslint npx~vitest npx~jest
        npm~run~typecheck npm~run~lint npm~run~test npm~test
        pnpm~run~typecheck pnpm~run~lint pnpm~run~test
    """),
    ("risky", """
        rm sudo curl wget ssh scp rsync dd chmod chown kill pkill eval exec xargs env
        python python3 node bash sh zsh claude agent aws terraform kubeseal
        git~push git~reset git~clean git~checkout git~rebase git~merge git~cherry-pick git~stash
        git~restore git~switch git~commit
        kubectl~apply kubectl~delete kubectl~exec kubectl~edit kubectl~patch kubectl~scale
        kubectl~rollout kubectl~port-forward kubectl~create kubectl~replace kubectl~config
        gh~api glab~api gh~pr~merge glab~mr~merge gh~pr~create glab~mr~create gh~pr~close glab~mr~close
        npm~publish npx~prisma prisma~migrate docker~run docker~exec helm~install helm~upgrade
        helm~uninstall pass~insert pass~rm pass~edit opencode~run
    """),
]
RULES = [(label, [p.replace("~", " ") for p in words.split()]) for label, words in RULES]

SKIP = {"cd", "export", "source", ".", "set", "unset", "local", "return", "exit", "fi", "then", "do",
        "done", "else", "elif", "if", "for", "while", "until", "case", "esac", "in", "{", "}", "!", "time"}


def parse_args():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--days", type=int, default=30, help="look back this many days (default 30)")
    p.add_argument("--top", type=int, default=25, help="show this many suggestions (default 25)")
    p.add_argument("--json", action="store_true", help="print machine-readable JSON")
    return p.parse_args()


def commands(days):
    since = int((time.time() - days * 86400) * 1000)
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    rows = con.execute(
        """
        select json_extract(data, '$.state.input.command') from session_part
         where type = 'tool' and json_extract(data, '$.name') = 'shell' and time_created >= ?1
        union all
        select json_extract(data, '$.state.input.command') from part
         where json_extract(data, '$.tool') = 'bash' and time_created >= ?1
        """,
        (since,),
    ).fetchall()
    con.close()
    return [r[0] for r in rows if r[0]]


def drop_heredocs(command):
    """Remove heredoc bodies so their lines are not read as commands."""
    out, delim = [], None
    for line in command.split("\n"):
        if delim is not None:
            if line.strip() == delim:
                delim = None
            continue
        out.append(line)
        m = re.search(r"<<-?\s*['\"]?([A-Za-z_][A-Za-z0-9_]*)['\"]?", line)
        if m:
            delim = m.group(1)
    return "\n".join(out)


def simple_commands(command):
    """Split into simple commands on ; && || | and newlines, respecting quotes."""
    lexer = shlex.shlex(drop_heredocs(command), posix=True, punctuation_chars=";&|\n()")
    lexer.whitespace = " \t\r"
    lexer.whitespace_split = True
    lexer.commenters = "#"
    current = []
    try:
        for tok in lexer:
            if tok and set(tok) <= set(";&|\n()"):
                if current:
                    yield current
                current = []
            else:
                current.append(tok)
    except ValueError:  # unbalanced quotes: use what we have
        pass
    if current:
        yield current


def pattern(words):
    while words and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[0]):
        words = words[1:]  # VAR=value prefixes
    if not words:
        return None
    base = os.path.basename(words[0].rstrip("/"))
    if base in SKIP or not re.match(r"^[\w.+-]+$", base):
        return None
    keep = [base]
    depth = DEPTH.get(base, 1)
    for w in words[1:]:
        if len(keep) >= depth:
            break
        if w.startswith("-") or "/" in w or "=" in w or "$" in w:
            break
        keep.append(w)
    # Behaviour-picking flags stay in the pattern.
    for flagged in sorted(KEEP_FLAGS, key=len, reverse=True):
        head = flagged.split()
        if words[: len(head)] == head or ([base] + words[1 : len(head)]) == head:
            keep = head
            break
    return " ".join(keep) + " *"


def classify(pat):
    stem = pat[:-2]
    best, best_len = "writes", -1
    for label, prefixes in RULES:
        for p in prefixes:
            if (stem == p or stem.startswith(p + " ")) and len(p) > best_len:
                best, best_len = label, len(p)
    return best


def strip_jsonc(text):
    text = re.sub(r"(?m)^\s*//[^\n]*", "", re.sub(r"/\*.*?\*/", "", text, flags=re.S))
    return re.sub(r",(\s*[}\]])", r"\1", text)


def allowed_patterns():
    try:
        cfg = json.loads(strip_jsonc(open(CONFIG).read()))
    except (OSError, ValueError):
        return set()
    out = set()
    rules = cfg.get("permissions")
    for rule in rules if isinstance(rules, list) else []:
        if rule.get("action") == "shell" and rule.get("effect") == "allow":
            out.add(rule.get("resource"))
    legacy = cfg.get("permission")
    bash = legacy.get("bash") if isinstance(legacy, dict) else None
    if isinstance(bash, dict):
        out |= {k for k, v in bash.items() if v == "allow"}
    return out


def covered(pat, allowed):
    stem = pat[:-2]
    for a in allowed:
        if a in ("*", pat):
            return True
        if a.endswith(" *") and (stem + " ").startswith(a[:-1]):
            return True
    return False


def main():
    args = parse_args()
    counts, examples = Counter(), defaultdict(str)
    for cmd in commands(args.days):
        for words in simple_commands(cmd):
            pat = pattern(words)
            if pat:
                counts[pat] += 1
                example = " ".join(words)
                if not examples[pat] or len(example) < len(examples[pat]):
                    examples[pat] = example
    allowed = allowed_patterns()
    rows = [
        {"pattern": p, "count": n, "safety": classify(p), "example": examples[p][:70]}
        for p, n in counts.most_common()
        if not covered(p, allowed)
    ][: args.top]
    if args.json:
        print(json.dumps({"days": args.days, "already_allowed": sorted(allowed), "suggestions": rows}, indent=2))
        return
    print(f"Shell commands agents ran in the last {args.days} days that no rule allows yet "
          f"({len(allowed)} allow rules found in {CONFIG}):\n")
    print(f"{'runs':>5}  {'safety':<9}  {'pattern':<26}  example")
    for r in rows:
        print(f"{r['count']:>5}  {r['safety']:<9}  {r['pattern']:<26}  {r['example']}")
    for label in ("read-only", "checks"):
        pats = [r["pattern"] for r in rows if r["safety"] == label]
        if pats:
            print(f"\n{label} patterns, ready to paste into opencode.jsonc \"permissions\":")
            for p in pats:
                print("  " + json.dumps({"action": "shell", "resource": p, "effect": "allow"}) + ",")


if __name__ == "__main__":
    main()
