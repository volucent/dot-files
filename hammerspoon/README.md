# Hammerspoon

App hotkeys, a key-usage counter and opencode status in the menu bar. `install-mac.sh` links `init.lua`, `keycount.lua`, `opencode.lua` and `opencode-keys.lua` into `~/.hammerspoon/`.

## opencode menu bar

`opencode.lua` shows `! N` (red) for sessions waiting for you, `● N` for sessions working, and `◇` when nothing runs. Click it for the list, today's tokens and a shortcut to Ghostty. It notifies when a session starts waiting and when a top-level session finishes, except for routine Hive completions.

Hive sessions (`ses_hive_` IDs) stay visible in the menu. The `quiet-hive` CLI plugin applies the same completion filter to OpenCode sounds and notifications. Keep `-opencode.notifications` and `./quiet-hive` together in `cli.json` so only one notifier runs. Questions, permission requests and errors still use normal OpenCode alerts.

**◷ Timed runs** stay in Working between iterations. The clock in the session header shows the scheduled end in local time. Intermediate successes skip completion alerts and **To review**. The final result follows the normal rules.

The [schedule query](../opencode/plugins/workbench/iterations.sql) recognises active repeating automations with an expiry and batches of scheduled prompts created within a minute of each other, including a separate final check-in. A single reminder or an ongoing subscription doesn't mute a conversation.

Parallel builds count as one conversation. `●3` means three active subagents (`◷3` during a timed run). The parent stays out of **To review** while workers run or their replies are queued. Click **Subagents** in the sidebar to search all workers, and **← Parent** in a child’s header to go back. Routine child completions are silent.

`hive.lua` checks the local Hive coordinator every ten seconds for the `hive` workspace. One Chief of Staff banner and sound announces each new human checkpoint or completed assignment. Clicking it opens Ghostty. Run `bun run hive inbox hive` for decisions or `bun run hive issue show hive ISSUE` for results. The first successful check skips old completions. Hammerspoon remembers announced checkpoints across reloads.

- Working sessions and usage come from opencode's database, read-only.
- "Waiting for you" comes from status files the opencode `workbench` plugin writes per open window (`~/.local/state/opencode-workbench/`), since the database doesn't record it.

## opencode shortcuts

Ghostty handles every ⌘ shortcut itself, so opencode never sees them. `opencode-keys.lua` catches them first, but only when the focused Ghostty window is opencode (its title starts with `OC | `, or is `OpenCode` on the home screen). In every other window they keep their Ghostty meaning.

| Shortcut | In an opencode window |
|---|---|
| ⌘N | New opencode session (sends Ctrl+X N) instead of a new Ghostty window. The workbench plugin starts it in a git worktree unless you opted out. |
| ⌘V | Paste a clipboard image into the prompt (sends Ctrl+V for PNG, TIFF or JPEG). Use ⌃⇧⌘4 to capture a region to the clipboard. Text paste stays with Ghostty. |

Add more in `M.bindings`.

## Screenshots

Press **F6**, drag a rectangle, then paste with **⌘V**. This sends the native **⌃⌘⇧4** shortcut to copy the selection directly to the clipboard. **Esc** cancels. **⌘⇧4** still saves a file.

## COC

**COC** = Control + Option + Command (⌃⌥⌘). `COC+k` means hold ⌃⌥⌘ and tap `k`.

- macOS and the apps used here leave ⌃⌥⌘ + letter free. Rectangle only takes ⌃⌥⌘←/→.
- Hotkeys match the modifiers exactly. Hyper (⌃⌥⇧⌘) adds Shift and does not trigger them.
- On the Voyager, make one key send COC: in Oryx, set its hold to Control + Option + Command.

| Hotkey | Does |
|---|---|
| COC+B | Default browser |
| COC+C | Claude Desktop |
| COC+D | DBeaver |
| COC+F | Finder |
| COC+G | Grok Bot |
| COC+L | Linear |
| COC+M | Messaging cycle: Telegram → Signal → hide both → repeat |
| COC+P | Spotify |
| COC+S | Slack |
| COC+T | Terminal (Ghostty, set in `init.lua`) |
| COC+Z | Zed |
| COC+K | Key-usage report |
| COC+R | Reload config |

Pressing an app's hotkey while that app is in front hides it.

COC+M steps through `MESSAGING` in `init.lua`. Each step shows one app and hides the rest of the list. The step after
the last app hides them all. The current step comes from the app in front, so switching away restarts at Telegram. Add
WhatsApp or others by adding their bundle IDs to the list.

## Key counter

`keycount.lua` counts presses per key and per ⌃/⌥/⌘ shortcut. It stores counts only, never text or key order. Data goes
to `~/.hammerspoon/keycounts.json`, which stays outside this repo. It needs Hammerspoon allowed in System Settings →
Privacy & Security → Accessibility.
