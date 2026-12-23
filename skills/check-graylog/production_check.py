"""On-demand Finance production error comparison. No local log storage."""

import base64
import json
import re
import subprocess
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode


QUERY = (
    "kubernetes_namespace_name:fin-plat-production AND kubernetes_container_name:finance-platform* "
    "AND (level:50 OR level:60 OR message:(error OR exception OR failed OR timeout OR fatal OR panic OR unhandled "
    'OR uncaught OR ECONNRESET OR ECONNREFUSED OR ETIMEDOUT OR OOMKilled OR "out of memory" OR "data corruption")) '
    'AND NOT (message:"Multicast message id" AND message:"succeeded true" AND message:"error undefined")'
)
LIMIT = 2500
HOUR = timedelta(hours=1)
MS = timedelta(milliseconds=1)
CRITICAL = re.compile(r"\b(fatal|panic|uncaught|unhandled|oomkilled|out of memory|data corruption)\b", re.I)


def utc(time):
    return time.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def search(url, auth, query, start, end, depth=0):
    # Split saturated windows instead of sampling only the newest errors.
    params = urlencode({
        "query": query, "from": utc(start), "to": utc(end - MS),
        "limit": LIMIT, "sort": "timestamp:desc",
        "fields": "timestamp,kubernetes_container_name,message,level",
    })
    result = json.loads(subprocess.check_output(
        ["curl", "-fsS", "--proto", "=https", "-m", "35", "-H", "@-", "-H", "Accept: application/json", url + "?" + params],
        input=f"Authorization: Basic {auth}\n".encode(),
    ))
    if result.get("errors") or result.get("timed_out"):
        raise RuntimeError("Graylog returned partial results")
    if result["total_results"] > len(result["messages"]):
        mid = start + MS * ((end - start) // MS // 2)
        if depth >= 8 or mid == start:
            raise RuntimeError("Search saturated; narrow the query")
        yield from search(url, auth, query, start, mid, depth + 1)
        yield from search(url, auth, query, mid, end, depth + 1)
        return
    for row in result["messages"]:
        yield row["message"]


def signature(text):
    line = text.strip().split("\n", 1)[0]
    line = re.sub(r"\x1b\[[0-9;]*m", "", line)
    line = re.sub(r"https?://\S+|\S+@\S+|Bearer\s+\S+|\b[\w-]{32,}\b", "<redacted>", line, flags=re.I)
    line = re.sub(r"\b(?=[\w-]*\d)[\w-]{6,}\b|\b\d+\b", "#", line)
    return line[:160]


def main():
    base = subprocess.check_output(["pass", "fp/graylog/url"], text=True).splitlines()[0].rstrip("/")
    url = base + "/api/search/universal/absolute"
    token = subprocess.check_output(["pass", "fp/graylog/token"]).splitlines()[0]
    auth = base64.b64encode(token + b":token").decode()
    end = datetime.now(timezone.utc).replace(microsecond=0)
    previous, current = Counter(), Counter()
    times = {}
    repay = "kubernetes_container_name:finance-platform-workers-repay"
    for group in (repay, "NOT " + repay):
        for counts, stop in ((previous, end - HOUR), (current, end)):
            for row in search(url, auth, QUERY + " AND " + group, stop - HOUR, stop):
                level = str(row.get("level"))
                prefix = {"50": "ERROR ", "60": "FATAL "}.get(level, "")
                key = (row["kubernetes_container_name"], prefix + signature(row["message"]))
                counts[key] += 1
                if counts is current:
                    stamp = row["timestamp"]
                    first, last = times.get(key, (stamp, stamp))
                    times[key] = min(stamp, first), max(stamp, last)

    print(utc(end - HOUR), "to", utc(end), "vs preceding hour")
    print("Matching lines (current / previous):", sum(current.values()), "/", sum(previous.values()))
    for key, count in current.most_common():
        before = previous[key]
        if CRITICAL.search(key[1]):
            reason = "critical"
        elif not before and (count >= 3 or key[1].startswith("ERROR ")):
            reason = "new"
        elif before and count >= max(10, 3 * before):
            reason = "spike"
        else:
            continue
        print(json.dumps([reason, key[0], count, before, *times[key], key[1]]))


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError, ValueError, KeyError, RuntimeError) as error:
        sys.exit(f"Production check incomplete: {error}")
