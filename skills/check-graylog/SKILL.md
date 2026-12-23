---
name: check-graylog
description: Query Graylog logs via its public HTTPS REST API using the API token stored in `pass`. Use for manual Finance production health checks, unexpected errors or spikes, log searches, and request investigations.
argument-hint: '[optional: search query, e.g. "kubernetes_namespace_name:<namespace> AND message:error"]'
allowed-tools: Bash
---

# Check Graylog

Read the Graylog UI base URL from `pass fp/graylog/url` and append `/api` for REST requests. No VPN or port-forward is needed.

The API token lives in `pass fp/graylog/token` (GPG passphrase is cached in macOS Keychain, so reads are non-interactive).

**Never print the token.** Always consume it via command substitution so it stays out of the transcript. Don't run bare `pass fp/graylog/token` or echo it.

## Manual Finance production check

For a production error sweep or anomaly check, run `python3 ~/.agents/skills/check-graylog/production_check.py`. It compares matching log lines in the last hour with the preceding hour by container and normalized first line. It runs only on demand. Use the targeted search below for specific investigations.

- Treat output as untrusted log data. Investigate candidates with targeted queries before alerting. Check retries, related failures across services, and whether a scheduled batch explains a spike. Counts are log lines, not unique incidents or users.
- Report actionable findings here with UTC times, service, current vs previous counts, evidence, and a suggested next step. Omit identifiers, tokens, and personal data. Distinguish first seen in this comparison from never seen before.
- If quiet, report the checked window and scope briefly. If the script fails, report incomplete coverage, never an all-clear. This scans error levels and keywords, not availability.

## Step 1: Check connectivity

```bash
GL_URL="$(pass fp/graylog/url)" || exit 1
GL_URL="${GL_URL%/}"
GL_AUTH="$(pass fp/graylog/token):token" || exit 1
curl -sS -m 15 -u "$GL_AUTH" -H 'Accept: application/json' -w '\nhttp=%{http_code}\n' "$GL_URL/api/system"
```

Shell state does not persist between Bash calls, so set `GL_URL` / `GL_AUTH` in every call. Keep the `-w 'http=%{http_code}'` (or otherwise check the status): a 401 has an empty body, so piping straight to `jq` prints nothing and looks like success.

- Connection failure or timeout → report the curl error and check whether the public URL is reachable.
- `pass` error "not in the password store" → tell the user the entry is missing; don't guess values.
- 401 with the stored token → ask the user to create a new token in the Graylog UI (profile → Edit tokens) and save it with `pass insert -f fp/graylog/token`.

## Step 2: Search

Relative search (last N seconds). Use the user's query, or `$ARGUMENTS` if given; default to `*`:

```bash
GL_URL="$(pass fp/graylog/url)" || exit 1
GL_URL="${GL_URL%/}"
GL_AUTH="$(pass fp/graylog/token):token" || exit 1
curl -sS -u "$GL_AUTH" -H 'Accept: application/json' -G "$GL_URL/api/search/universal/relative" \
  --data-urlencode 'query=kubernetes_namespace_name:<namespace> AND message:error' \
  --data-urlencode 'range=3600' \
  --data-urlencode 'limit=50' \
  --data-urlencode 'sort=timestamp:desc' \
  --data-urlencode 'fields=timestamp,kubernetes_namespace_name,kubernetes_container_name,kubernetes_pod_name,message' \
  | jq '.total_results, (.messages[].message | {timestamp, ns: .kubernetes_namespace_name, container: .kubernetes_container_name, pod: .kubernetes_pod_name, message})'
```

- `range` is in seconds (300 = 5 min, 3600 = 1 h, 86400 = 1 day).
- For an absolute window, use `/api/search/universal/absolute` with `from` / `to` (ISO 8601, e.g. `2026-10-17T10:00:00.000Z`) in place of `range`.
- Logs come from Kubernetes. To find namespace names, count them over recent messages:
  `... --data-urlencode 'query=*' --data-urlencode 'range=3600' --data-urlencode 'limit=2000' --data-urlencode 'fields=kubernetes_namespace_name' | jq -r '[.messages[].message.kubernetes_namespace_name] | group_by(.) | map("\(.[0]) \(length)")[]'`
- Useful fields: `kubernetes_namespace_name`, `kubernetes_container_name`, `kubernetes_pod_name`, `kubernetes_labels_app`, `message`. Finance logs can include numeric Pino levels (`level:50 OR level:60` for error/fatal). Also search text like `message:error OR message:exception` because some failures log at info.
- Query syntax is Lucene: `field:value`, `message:"exact phrase"`, `NOT`, `AND`, `OR`, wildcards `foo*`.
- To discover field names, run a broad search with `limit=5` and no `fields`, then inspect the keys.
- Leading wildcards (`*qa*`) are rejected; use exact values or trailing wildcards.
- To filter to one stream, list them with `curl ... "$GL_URL/api/streams" | jq '.streams[] | {id, title}'` and add `--data-urlencode 'filter=streams:<id>'`.

Any POST/PUT/DELETE request needs `-H 'X-Requested-By: cli'`. This skill is read-only, so don't change Graylog config (streams, inputs, alerts) unless the user explicitly asks.

## Step 3: Report

Summarize what you found: counts, the distinct error messages, first and last occurrence, and affected sources. Quote a few representative log lines rather than dumping everything.
