# Hammerspoon

App hotkeys and a key-usage counter. `install-mac.sh` links `init.lua` and `keycount.lua` into `~/.hammerspoon/`.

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
