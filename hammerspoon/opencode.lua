-- opencode status in the menu bar.
--   ! N   sessions waiting for you (permission or question), red
--   ● N   sessions working
--   ◷ N   timed runs, including the gaps between passes
--   ◇     nothing running
-- Click for the list, today's token usage and a shortcut to Ghostty.
-- Notifies when a session starts waiting for you and when a top-level session finishes.
--
-- Sources, all local: opencode's database (read-only, for working sessions and
-- usage) and the status files the opencode "workbench" plugin writes for each
-- open window (for "waiting for you", which the database doesn't record).
local M = {}

local HOME = os.getenv("HOME")
local DB = HOME .. "/.local/share/opencode/opencode.db"
local STATUS_DIR = HOME .. "/.local/state/opencode-workbench"
local function workbenchQuery(name)
  local file = io.open(HOME .. "/.config/opencode/plugins/workbench/" .. name .. ".sql")
  if not file then return "select null as id, 0 as running, 0 as queued where 0" end
  local query = file:read("*a")
  file:close()
  return query
end
local iterations = workbenchQuery("iterations")
local workers = workbenchQuery("workers")
local POLL_SECONDS = 3
local STALE_MS = 10000 -- status files older than this belong to closed windows
local RED = { red = 0.69, green = 0.5, blue = 0.5 }     -- Slate red
local YELLOW = { red = 0.75, green = 0.68, blue = 0.53 } -- Slate yellow

local menu = hs.menubar.new(true, "opencode")
local state = { waiting = {}, working = {}, today = nil }
local seenWaiting, seenWorking = {}, {}

local function nowMs() return math.floor(hs.timer.secondsSinceEpoch() * 1000) end

local function sql(query)
  -- %q escapes newlines as shell continuations, joining adjacent SQL words.
  query = query:gsub("\n", " ")
  local out, ok = hs.execute(string.format("/usr/bin/sqlite3 -readonly -json %q %q", DB, query))
  if not ok or not out or out == "" then return {} end
  return hs.json.decode(out) or {}
end

local function startOfDayMs()
  local t = os.date("*t")
  return os.time({ year = t.year, month = t.month, day = t.day, hour = 0 }) * 1000
end

local function fmt(n)
  n = tonumber(n) or 0
  if n >= 1e6 then return string.format("%.1fM", n / 1e6) end
  if n >= 1e3 then return string.format("%dK", math.floor(n / 1e3 + 0.5)) end
  return tostring(math.floor(n))
end

local function readWaiting()
  local waiting = {}
  if not hs.fs.attributes(STATUS_DIR) then return waiting end
  for file in hs.fs.dir(STATUS_DIR) do
    if file:match("^%d+%.json$") then -- one per opencode window, named by its pid
      local path = STATUS_DIR .. "/" .. file
      local status = hs.json.read(path)
      local age = nowMs() - ((status and status.updated) or 0)
      if age > 3600 * 1000 then os.remove(path) end -- left by a window that was killed
      if status and age < STALE_MS then
        for _, tab in ipairs(status.tabs or {}) do
          if tab.attention then waiting[tab.id] = tab.title or tab.id end
        end
      end
    end
  end
  return waiting
end

local function readWorking()
  local working = {}
  -- Keep a timed run present between passes, so only the final idle transition
  -- notifies. The 6h stale-process cutoff applies to ordinary turns only.
  local rows = sql(string.format([[
    select s.id, coalesce(s.title, 'New session') as title,
           r.id is not null as iterating, coalesce(w.running, 0) as workers
    from session_v2 s left join (%s) r on r.id = s.id left join (%s) w on w.id = s.id
    where s.time_archived is null and s.parent_id is null and (r.id is not null or w.running > 0 or w.queued or
      (coalesce(s.time_busy, 0) > coalesce(s.time_idle, 0) and s.time_busy > %d))]],
    iterations, workers, nowMs() - 6 * 3600 * 1000))
  for _, r in ipairs(rows) do working[r.id] = { title = r.title, workers = r.workers, iterating = r.iterating == 1 } end
  return working
end

local function readToday()
  local rows = sql(string.format([[
    select coalesce(sum(json_extract(data, '$.tokens.input') + json_extract(data, '$.tokens.output')), 0) as tokens,
           coalesce(sum(json_extract(data, '$.cost')), 0) as cost,
           count(distinct session_id) as sessions
    from session_message where type = 'assistant' and time_created >= %d]], startOfDayMs()))
  return rows[1]
end

local function count(t) local n = 0 for _ in pairs(t) do n = n + 1 end return n end

local function focusGhostty() hs.application.launchOrFocus("Ghostty") end

-- The OpenCode desktop app's icon, read from its bundle; nil if it isn't
-- installed. macOS always draws Hammerspoon's own icon on the left of a
-- notification (setIdImage no longer works), so this goes on the right.
local opencodeIcon = hs.image.imageFromAppBundle("ai.opencode.desktop")

local function notify(title, text)
  hs.notify.new(focusGhostty, { title = title, informativeText = text, withdrawAfter = 10, contentImage = opencodeIcon }):send()
end

local function render()
  local nWait, nWork = count(state.waiting), count(state.working)
  local nTimed = 0
  for _, s in pairs(state.working) do if s.iterating then nTimed = nTimed + 1 end end
  local title
  if nWait == 0 and nWork == 0 then
    title = hs.styledtext.new("◇")
  else
    title = hs.styledtext.new("")
    if nWait > 0 then title = title .. hs.styledtext.new("! " .. nWait .. " ", { color = RED }) end
    if nTimed > 0 then title = title .. hs.styledtext.new("◷ " .. nTimed .. " ", { color = YELLOW }) end
    if nWork > nTimed then title = title .. hs.styledtext.new("● " .. (nWork - nTimed), { color = YELLOW }) end
  end
  menu:setTitle(title)
  menu:setTooltip(string.format("opencode: %d waiting, %d timed, %d working", nWait, nTimed, nWork - nTimed))
end

local function buildMenu()
  local items = {}
  local function section(label, entries)
    if #entries == 0 then return end
    table.insert(items, { title = label, disabled = true })
    for _, e in ipairs(entries) do table.insert(items, e) end
    table.insert(items, { title = "-" })
  end
  local waiting, working = {}, {}
  for _, title in pairs(state.waiting) do table.insert(waiting, { title = "! " .. title, fn = focusGhostty }) end
  for id, s in pairs(state.working) do
    if not state.waiting[id] then
      local count = s.workers > 0 and string.format(" · %d running", s.workers) or ""
      table.insert(working, { title = (s.iterating and "◷ " or "● ") .. s.title .. count, fn = focusGhostty })
    end
  end
  section("Waiting for you", waiting)
  section("Working", working)
  local t = state.today
  if t then
    local cost = (tonumber(t.cost) or 0) > 0 and string.format(" · $%.2f", t.cost) or ""
    table.insert(items, { title = string.format("Today: %s tokens%s · %d sessions", fmt(t.tokens), cost, t.sessions or 0), disabled = true })
  end
  table.insert(items, { title = "Open Ghostty", fn = focusGhostty })
  return items
end

local function tick()
  local ok, err = pcall(function()
    state.waiting = readWaiting()
    state.working = readWorking()
    state.today = readToday()
  end)
  if not ok then
    menu:setTitle("◇?")
    menu:setTooltip("opencode status failed: " .. tostring(err))
    return
  end
  for id, title in pairs(state.waiting) do
    if not seenWaiting[id] then notify("opencode needs you", title) end
  end
  for id, s in pairs(seenWorking) do
    if not state.working[id] and not id:match("^ses_hive_") then
      notify("opencode finished", s.title)
    end
  end
  seenWaiting, seenWorking = state.waiting, state.working
  render()
end

menu:setMenu(buildMenu)
M.timer = hs.timer.doEvery(POLL_SECONDS, tick)
tick()

M.refresh = tick
M.state = function() return state end
return M
