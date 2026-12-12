---
description: Suggest shell commands to allow, from what agents ran recently
---
These are the shell commands agents ran in the last 30 days that no permission rule allows yet, counted and labelled by safety:

!`python3 ~/.config/opencode/scripts/allow-suggest.py --days 30 --top 30`

Help me pick which to allow:

1. Show the list grouped by label: read-only, checks, writes, risky. For each group, say in one line why it is safe or not.
2. Recommend allowing the read-only patterns. Offer the checks patterns as a second choice (they run project code such as tests and type-checks, but don't edit files). Leave writes and risky patterns out unless I name them.
3. Wait for my answer. Then add exactly the patterns I chose to the `permissions` array in `~/.config/opencode/opencode.jsonc`, one rule each: `{"action": "shell", "resource": "<pattern>", "effect": "allow"}`. Create the array if it is missing, keep every other setting, and put the new rules after any broader `ask` rule, since the last matching rule wins.
4. Check the file still parses (`python3 -c 'import json,re,sys; json.loads(re.sub(r",(\s*[}\]])", r"\1", re.sub(r"(?m)^\s*//.*", "", open(sys.argv[1]).read())))' ~/.config/opencode/opencode.jsonc`) and tell me what you added.
