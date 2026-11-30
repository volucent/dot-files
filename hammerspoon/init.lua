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
  M = "com.spotify.client",               -- Music: Spotify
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

-- Key usage counter (counts only). COC+K shows the top keys and shortcuts.
keycount = require("keycount")
hs.hotkey.bind(COC, "K", function()
  hs.alert.show(keycount.report(), { textFont = "Menlo", textSize = 14 }, 10)
end)
hs.shutdownCallback = function() keycount.save() end

-- COC+R reloads this file after you edit it.
hs.hotkey.bind(COC, "R", hs.reload)

-- Lets `hs -c '...'` in a terminal talk to Hammerspoon.
require("hs.ipc")

hs.alert.show("Hammerspoon loaded")
