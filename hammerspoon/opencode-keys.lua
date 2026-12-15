-- macOS shortcuts for opencode running in Ghostty.
-- Ghostty handles every ⌘ shortcut itself, so opencode never sees them. This
-- catches the ones below first, but only when the focused Ghostty window is
-- opencode (opencode sets the title to "OC | <session>", or "OpenCode" on its
-- home screen). Everywhere else they keep their Ghostty meaning.
-- Needs Hammerspoon in System Settings → Privacy & Security → Accessibility.
local M = {}

local GHOSTTY = "com.mitchellh.ghostty"
-- Physical key codes (U.S. ANSI positions), so they work with any input source.
local KEY = { n = 45, x = 7, v = 9 }

-- Check formats only; OpenCode reads the image itself via prompt.paste.
local function hasImage()
  for _, uti in ipairs(hs.pasteboard.contentTypes() or {}) do
    if uti == "public.png" or uti == "public.tiff" or uti == "public.jpeg" then return true end
  end
  return false
end

-- ⌘ + key → keys sent to opencode instead. opencode's leader key is Ctrl+X.
M.bindings = {
  { key = KEY.n, does = "new session", send = { { { "ctrl" }, KEY.x }, { {}, KEY.n } } },
  { key = KEY.v, does = "paste image", when = hasImage, send = { { { "ctrl" }, KEY.v } } },
}

function M.isOpencode(app, title)
  if not app or app:bundleID() ~= GHOSTTY then return false end
  title = title or ""
  return title:sub(1, 5) == "OC | " or title == "OpenCode"
end

local function send(strokes)
  for _, s in ipairs(strokes) do
    hs.eventtap.event.newKeyEvent(s[1], s[2], true):post()
    hs.eventtap.event.newKeyEvent(s[1], s[2], false):post()
  end
end

local types = hs.eventtap.event.types
M.tap = hs.eventtap.new({ types.keyDown }, function(event)
  local flags = event:getFlags()
  if not (flags.cmd and not flags.ctrl and not flags.alt and not flags.shift) then return false end
  local code = event:getKeyCode()
  for _, b in ipairs(M.bindings) do
    if b.key == code then
      local app = hs.application.frontmostApplication()
      local win = app and app:focusedWindow()
      if not M.isOpencode(app, win and win:title()) then return false end
      if b.when and not b.when() then return false end
      -- Post after this callback returns, so the new events aren't seen mid-tap.
      hs.timer.doAfter(0, function() send(b.send) end)
      return true
    end
  end
  return false
end)
M.tap:start()

return M
