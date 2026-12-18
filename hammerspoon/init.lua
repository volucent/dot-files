-- Hammerspoon config. Linked to ~/.hammerspoon/init.lua by install-mac.sh.
--
-- COC = Control + Option + Command (⌃⌥⌘). "COC+k" means hold ⌃⌥⌘ and tap k.
-- macOS and the apps here use almost nothing on ⌃⌥⌘ + letter, so these never clash.
-- Hotkeys match exactly: a Voyager "Hyper" key (⌃⌥⇧⌘) adds Shift and will NOT
-- trigger them. Give the Voyager key Control + Option + Command instead.
local COC = { "ctrl", "alt", "cmd" }

-- macOS has no default-terminal setting (shell scripts still open in Terminal.app),
-- so the terminal is set here.
local TERMINAL = "com.mitchellh.ghostty"

-- Use macOS's clipboard capture so the usual Cmd+Shift+4 still saves a file.
hs.hotkey.bind({}, "F6", function()
  hs.eventtap.keyStroke({ "ctrl", "cmd", "shift" }, "4", 0)
end)

-- Default browser, looked up on each press so it follows System Settings.
local function defaultBrowser()
  return hs.urlevent.getDefaultHandler("http")
end

-- COC+letter opens or focuses an app. Pressing it again while that app is in
-- front hides it, which drops you back where you were.
-- Values are bundle IDs (or functions returning one): process names differ from
-- app names. Find one with: osascript -e 'id of app "Some App"'
local apps = {
  B = defaultBrowser,                     -- Browser (default)
  C = "com.anthropic.claudefordesktop",   -- Claude Desktop
  D = "org.jkiss.dbeaver.core.product",   -- DBeaver
  F = "com.apple.finder",                 -- Finder
  G = "com.anysphere.sand",               -- Grok Bot
  L = "com.linear",                       -- Linear
  P = "com.spotify.client",               -- Player: Spotify
  S = "com.tinyspeck.slackmacgap",        -- Slack
  T = TERMINAL,                           -- Terminal
  Z = "dev.zed.Zed",                      -- Zed
}

for key, target in pairs(apps) do
  hs.hotkey.bind(COC, key, function()
    local bundleID = type(target) == "function" and target() or target
    if not bundleID then return end
    local front = hs.application.frontmostApplication()
    if front and front:bundleID() == bundleID and bundleID ~= "com.apple.finder" then
      front:hide()
    else
      hs.application.launchOrFocusByBundleID(bundleID)
    end
  end)
end

-- COC+M cycles messaging apps: Telegram → Signal → hide both → Telegram → ...
-- Each step shows one app and hides the others in the list. The step comes from
-- which app is in front, so switching away restarts the cycle at the first app.
local MESSAGING = {
  "ru.keepcoder.Telegram",                -- Telegram
  "org.whispersystems.signal-desktop",    -- Signal
}

local function cycle(group)
  local front = hs.application.frontmostApplication()
  local frontID = front and front:bundleID()
  local nextIndex = 1
  for i, id in ipairs(group) do
    if id == frontID then nextIndex = i + 1 end
  end
  for i, id in ipairs(group) do
    local app = i ~= nextIndex and hs.application.applicationsForBundleID(id)[1]
    if app then app:hide() end
  end
  -- Past the last app there is nothing to show: everything stays hidden.
  if group[nextIndex] then hs.application.launchOrFocusByBundleID(group[nextIndex]) end
end

hs.hotkey.bind(COC, "M", function() cycle(MESSAGING) end)

-- Key usage counter (counts only). COC+K shows the top keys and shortcuts.
keycount = require("keycount")
hs.hotkey.bind(COC, "K", function()
  hs.alert.show(keycount.report(), { textFont = "Menlo", textSize = 14 }, 10)
end)
hs.shutdownCallback = function() keycount.save() end

-- opencode sessions in the menu bar: waiting for you, working, today's tokens.
opencodeStatus = require("opencode")
hiveAlerts = require("hive")
-- ⌘N in an opencode window starts a new opencode session instead of a new Ghostty window.
opencodeKeys = require("opencode-keys")

-- COC+R reloads this file after you edit it.
hs.hotkey.bind(COC, "R", hs.reload)

-- Lets `hs -c '...'` in a terminal talk to Hammerspoon.
require("hs.ipc")

-- Hiding apps and the key counter both need Accessibility; without it hide() silently does nothing.
if hs.accessibilityState() then
  hs.alert.show("Hammerspoon loaded")
else
  hs.alert.show("Hammerspoon: allow it in System Settings → Privacy & Security → Accessibility,\n"
    .. "then reload (COC+R). Until then apps can't be hidden and keys aren't counted.", 8)
end
