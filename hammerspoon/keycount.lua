-- Counts how often each key and each shortcut is pressed. Counts only: no
-- typed text and no key order is stored, so nothing you type can be read back.
-- Saved to ~/.hammerspoon/keycounts.json every 5 minutes and when Hammerspoon quits.
-- Needs Hammerspoon in System Settings → Privacy & Security → Accessibility.
local M = {}

local FILE = os.getenv("HOME") .. "/.hammerspoon/keycounts.json"
local props = hs.eventtap.event.properties

local data = hs.json.read(FILE) or {}
data.since = data.since or os.date("%Y-%m-%d %H:%M")
data.keys = data.keys or {}     -- physical key → presses (Shift ignored)
data.combos = data.combos or {} -- ⌃⌥⌘ shortcuts, e.g. "⌘+tab", "⌃⇧+k"
data.total = data.total or 0

local MOD_ORDER = { { "ctrl", "⌃" }, { "alt", "⌥" }, { "shift", "⇧" }, { "cmd", "⌘" } }

local function save() hs.json.write(data, FILE, true, true) end

local function onKeyDown(event)
  if event:getProperty(props.keyboardEventAutorepeat) ~= 0 then return false end
  local key = hs.keycodes.map[event:getKeyCode()] or ("code " .. event:getKeyCode())
  data.keys[key] = (data.keys[key] or 0) + 1
  data.total = data.total + 1
  local flags = event:getFlags()
  if flags.cmd or flags.ctrl or flags.alt then
    local mods = ""
    for _, m in ipairs(MOD_ORDER) do if flags[m[1]] then mods = mods .. m[2] end end
    local combo = mods .. "+" .. key
    data.combos[combo] = (data.combos[combo] or 0) + 1
  end
  return false -- never block or change the key
end

local function top(tbl, n)
  local list = {}
  for k, v in pairs(tbl) do list[#list + 1] = { k, v } end
  table.sort(list, function(a, b) return a[2] > b[2] end)
  local out = {}
  for i = 1, math.min(n, #list) do out[i] = string.format("%-10s %d", list[i][1], list[i][2]) end
  return table.concat(out, "\n")
end

function M.report()
  return string.format("Since %s · %d keys\n\nTop keys\n%s\n\nTop shortcuts\n%s",
    data.since, data.total, top(data.keys, 15), top(data.combos, 10))
end

function M.reset()
  data = { since = os.date("%Y-%m-%d %H:%M"), keys = {}, combos = {}, total = 0 }
  save()
end

-- Kept on M so Lua doesn't garbage-collect the tap or timer.
M.tap = hs.eventtap.new({ hs.eventtap.event.types.keyDown }, onKeyDown):start()
M.timer = hs.timer.doEvery(300, save)
M.save = save

return M
