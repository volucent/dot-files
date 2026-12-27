"""Local marathon clock, run journal and one-shot wake reservations (macOS/Linux)."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
import tempfile
import time
from datetime import date, datetime, timedelta


def require(condition, message):
    if not condition:
        raise ValueError(message)


def stamp(epoch):
    return datetime.fromtimestamp(epoch).astimezone().isoformat(timespec="seconds")


def deadline(spec, now):
    text = spec.lower().replace(" ", "")
    duration = re.fullmatch(r"(?:(\d+)h)?(?:(\d+)m)?", text)
    if duration:
        hours, minutes = (int(n or 0) for n in duration.groups())
        seconds = 3600 * hours + 60 * minutes
        require(seconds > 0, "Duration must be positive")
        return now + seconds
    match = re.fullmatch(r"until(\d{1,2})(?::([0-5]\d))?(am|pm)?", text)
    require(match, "Expected 45m, 1h30m, 9h, 'until 8am' or 'until 20:00'")
    hour, minute, suffix = match.groups()
    hour, minute = int(hour), int(minute or 0)
    if suffix:
        require(1 <= hour <= 12, "Invalid 12-hour clock")
        hour = hour % 12 + (12 if suffix == "pm" else 0)
    require(hour < 24, "Invalid hour")
    # Round-trip both folds: choose the first future occurrence; reject DST gaps.
    for offset in (0, 1):
        day = date.fromtimestamp(now) + timedelta(days=offset)
        wall = datetime(day.year, day.month, day.day, hour, minute)
        candidates = {int(wall.replace(fold=f).timestamp()) for f in (0, 1)}
        valid = sorted(t for t in candidates if datetime.fromtimestamp(t) == wall)
        require(valid, "Nonexistent local time; specify a duration")
        for t in valid:
            if t > now:
                return t
    raise ValueError("No future deadline")


def git(*args):
    result = subprocess.run(["git", *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, errors="replace",
                            env=dict(os.environ, GIT_OPTIONAL_LOCKS="0", LC_ALL="C"))
    if result.returncode:
        if "not a git repository" in result.stderr and args == ("rev-parse", "--show-toplevel"):
            return None
        raise ValueError(f"Git {args[0]} failed; check the checkout before continuing")
    return result.stdout.rstrip("\n")


def snapshot():
    root = git("rev-parse", "--show-toplevel")
    if root is None:
        return dict(root=str(Path.cwd()), repo=str(Path.cwd()), base=None, branch=None)
    branch = git("branch", "--show-current")
    # An unborn branch has no HEAD object.
    head = None
    if not branch or git("for-each-ref", "--format=%(refname)", "refs/heads/" + branch):
        head = git("rev-parse", "HEAD")
    return dict(root=root, repo=str(Path(git("rev-parse", "--git-common-dir")).resolve()),
                base=head, branch=branch or "(detached)", remotes=git("remote").splitlines(),
                changes=git("status", "--porcelain=v1", "-uall").splitlines())


def save(path, state):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as out:
        json.dump(state, out, indent=2)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)


def active(state, now):
    return state["status"] == "running" and now < state["end"]


def check_owner(s, owner, now):
    require(active(s, now), "Run stopped or expired; inspect status")
    require(s["owner"] == owner, "Another session owns this run")


def check_push(s, verified):
    require(s["policy"] == "push", "Push disabled by run policy")
    original = s["baseline"]
    require(original["base"], "No initial Git baseline; keep local")
    current = snapshot()
    require(current["repo"] == original["repo"], "Different repository")
    require(current["branch"] == s["branch"], "Use the dedicated run branch")
    require(not current["changes"], "Run worktree is dirty")
    require(current["base"] == verified != original["base"], "Expected a verified new commit")
    git("merge-base", "--is-ancestor", original["base"], verified)
    require(not git("rev-list", "--merges", original["base"] + ".." + verified),
            "Unexpected merge in run history")
    require(active(s, int(time.time())), "Deadline reached during pre-push check")


def changed_lines():
    """Count the net diff against HEAD plus nonignored new text files."""
    total = 0
    for row in git("diff", "--no-ext-diff", "--no-textconv", "--numstat", "HEAD", "--").splitlines():
        added, removed, _ = row.split("\t", 2)
        if added != "-":
            total += int(added) + int(removed)
    for name in git("ls-files", "--others", "--exclude-standard", "-z").split("\0"):
        if not name:
            continue
        path = Path(name)
        if not stat.S_ISREG(path.lstat().st_mode):
            continue
        with path.open("rb") as f:
            block = f.read(8192)
            if b"\0" in block:
                continue
            while block:
                total += block.count(b"\n")
                if total > 500:
                    return total
                last = block[-1:]
                block = f.read(65536)
                if not block and last != b"\n":
                    total += 1
    return total


def progress(s, args, now):
    op = args.op
    if op == "begin":
        require("work" not in s, "Implementation already started; use guard")
        current = snapshot()
        require(current["root"] == str(Path.cwd()), "Run begin from the worktree root")
        if s["baseline"]["base"]:
            require(current["repo"] == s["baseline"]["repo"], "Different repository")
            require(not current["changes"], "Start in an isolated clean worktree")
        s["work"] = dict(root=current["root"], branch=current["branch"], head=current["base"],
                         iteration_head=current["base"],
                         checkpoint=now, heartbeat=now, iterations=0, pending={}, resolved={})
        return
    w = s.get("work")
    require(w, "Run begin before implementation")
    if op == "ready":
        require(args.worker not in w["resolved"], "Use a unique worker delivery ID")
        w["pending"].setdefault(args.worker, now)
        return
    if op == "resolve":
        require(args.worker in w["pending"] and args.outcome.strip(), "Unknown delivery or missing outcome")
        del w["pending"][args.worker]
        w["resolved"][args.worker] = args.outcome
        return
    require(str(Path.cwd()) == w["root"], "Run from the recorded implementation root")
    current = snapshot()
    require(current["branch"] == w["branch"], "Implementation branch changed")
    advanced = current["base"] != w["head"]
    if advanced:
        if w["head"]:
            git("merge-base", "--is-ancestor", w["head"], current["base"])
        w.update(head=current["base"], checkpoint=now, iterations=0)
    if op == "iteration":
        w["iterations"] = w["iterations"] + 1 if current["base"] == w["iteration_head"] else 0
        w["iteration_head"] = current["base"]
    w["lines"] = changed_lines() if current["base"] else None
    w["checked"] = now
    reasons = []
    if now - w["heartbeat"] >= 900:
        reasons.append("15m progress note due")
    if w["pending"]:
        reasons.append("Review worker deliveries: " + ", ".join(w["pending"]))
    if current["base"] and s["policy"] != "no-commit":
        if current["changes"] and now - w["checkpoint"] >= 1800:
            reasons.append("30m without checkpoint")
        if w["lines"] > 500:
            reasons.append("Over 500 uncommitted lines")
        if current["changes"] and w["iterations"] >= 2:
            reasons.append("Two iterations without checkpoint")
    w["due"] = reasons
    check_owner(s, args.owner, int(time.time()))


def update(s, args, now, patch):
    op = args.op
    if op == "status":
        return
    if op == "cancel":
        if s["status"] == "running":
            s.update(status="cancelled", stopped=min(now, s["end"]))
        return
    if op == "clear":
        require(s["owner"] == args.owner, "Wrong owner")
        require(s["wake"] and args.ticket == s["wake"]["ticket"], "Wrong reservation")
        s["wake"] = None
        return
    if op == "takeover":
        require(active(s, now) and s["owner"] == args.previous, "Stale owner or inactive run")
        s["owner"] = args.owner
        return
    check_owner(s, args.owner, now)
    if op in ("begin", "ready", "resolve", "iteration") or (op == "guard" and "work" in s):
        progress(s, args, now)
    elif op == "prepush":
        check_push(s, args.verified)
    elif op == "finish":
        s.update(status="finished", stopped=now, reason=args.reason)
    elif op == "note":
        require(isinstance(patch, dict) and patch and patch.keys() <= s["record"].keys(),
                "Supply a JSON object with existing record keys only")
        require(all(isinstance(v, str) for v in patch.values()), "Use text values")
        s["record"].update(patch)
        if "work" in s and any(patch.get(k, "").strip() for k in ("progress", "validation", "next")):
            s["work"]["heartbeat"] = now
    elif op == "reserve":
        require(not s["wake"], "Wake already reserved; reconcile it first")
        at = now + args.seconds
        require(now < at < s["end"], "Wake must be before the deadline")
        s["wake"] = dict(ticket=secrets.token_hex(8), at=at, when=stamp(at), job=None)
    elif op in ("bind", "consume"):
        wake = s["wake"]
        require(wake and args.ticket == wake["ticket"], "Unknown or consumed wake")
        if op == "bind":
            require(not wake["job"] and now < wake["at"], "Already bound or overdue")
            wake["job"] = args.job
        else:
            require(now >= wake["at"], "Premature wake")
            s["wake"] = None


def execute(args, folder, patch=None):
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (folder / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        now = int(time.time())
        if args.op == "start":
            end = deadline(args.budget, now)
            baseline = snapshot()
            for path in folder.glob("*.json"):
                old = json.loads(path.read_text())
                if active(old, now):
                    b = old["baseline"]
                    require(b["repo"] != baseline["repo"] and b["root"] != baseline["root"],
                            "Active run: " + old["id"])
            uid = secrets.token_hex(8)
            s = dict(id=uid, owner=args.owner, start=now, end=end, started=stamp(now),
                     deadline=stamp(end), status="running", baseline=baseline, wake=None,
                     mission=args.mission, constraints=args.constraints, success=args.success,
                     policy=args.policy, branch="marathon/" + uid,
                     record=dict.fromkeys("workspace baseline progress commits priorities blockers "
                                          "workers validation steering next".split(), ""))
            path = folder / (uid + ".json")
        else:
            require(re.fullmatch("[0-9a-f]{16}", args.id), "Invalid run ID")
            path = folder / (args.id + ".json")
            s = json.loads(path.read_text())
            update(s, args, now, patch)
        if args.op not in ("status", "prepush") and (args.op != "guard" or "work" in s):
            s["updated"] = stamp(now)
            save(path, s)
        if s["status"] == "running" and now >= s["end"]:
            s["status"] = "expired"
        elapsed = s.get("stopped", min(now, s["end"])) - s["start"]
        fraction = elapsed / (s["end"] - s["start"])
        phase = ("investigate" if fraction < .1 else "iterate" if fraction < .8 else
                 "stabilize" if fraction < .95 else "handoff")
        clock = dict(now=stamp(now), elapsed=elapsed, remaining=s["end"]-now if active(s, now) else 0,
                     phase=phase if active(s, now) else s["status"])
        if args.op in ("guard", "iteration") and "work" in s:
            w = s["work"]
            clock.update(due=w["due"], lines_at_least=w["lines"],
                         heartbeat_in=max(0, w["heartbeat"] + 900 - now))
            if w["due"] and not getattr(args, "stabilize", False):
                raise ValueError("; ".join(w["due"]) + ". Pause new work; use guard --stabilize")
        return clock if args.op in ("guard", "iteration", "prepush") else dict(s, clock=clock, path=str(path))


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--owner", default=os.getenv("OPENCODE_SESSION_ID"))
    sub = parser.add_subparsers(dest="op", required=True)
    start = sub.add_parser("start")
    start.add_argument("budget")
    for key in ("mission", "constraints", "success"):
        start.add_argument("--" + key, required=True)
    start.add_argument("--policy", choices=["push", "local", "no-commit"], default="push")
    for name in ("guard", "prepush", "status", "note", "finish", "cancel", "reserve", "bind", "consume",
                 "clear", "takeover", "begin", "iteration", "ready", "resolve"):
        p = sub.add_parser(name)
        p.add_argument("id")
        if name == "guard":
            p.add_argument("--stabilize", action="store_true", help="Checkpoint and recovery work only")
        if name in ("ready", "resolve"):
            p.add_argument("worker", help="unique delivery ID")
        if name == "resolve":
            p.add_argument("outcome")
        if name == "prepush":
            p.add_argument("verified", help="full tested commit SHA")
        if name in ("bind", "consume", "clear"):
            p.add_argument("ticket")
        if name == "bind":
            p.add_argument("job")
        if name == "reserve":
            p.add_argument("seconds", type=int)
        if name == "finish":
            p.add_argument("reason")
        if name == "takeover":
            p.add_argument("previous")
    args = parser.parse_args()
    if not args.owner and args.op not in ("status", "cancel"):
        parser.error("Provide --owner SESSION_ID before the command")
    folder = Path(os.environ.get("XDG_STATE_HOME") or Path.home()/".local/state") / "marathon"
    require(folder.is_absolute(), "XDG_STATE_HOME must be absolute")
    patch = json.load(sys.stdin) if args.op == "note" else None
    print(json.dumps(execute(args, folder, patch), indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, OverflowError) as error:
        sys.exit(f"marathon: {error}")
