-- One watcher per Mac, independent of how many OpenCode windows are open.
local M = {}
local socket = os.getenv("HOME") .. "/.local/share/hive/control.sock"
local key = "hive.chief.alerts.v1"
local task

-- Remember the checkpoint, not just the issue: a revision can ask again.
-- Keep decision tokens and message contents out of settings and banners.
local function update(rows)
  local seen = hs.settings.get(key)
  local first = seen == nil
  seen = seen or {}
  local changed = first
  for _, row in ipairs(rows) do
    local done = row.phase == "done"
    if row.ws == "hive" and (done or row.next == "human") then
      local id = row.issue
      local mark = done and "done" or hs.hash.SHA256(row.token)
      if seen[id] ~= mark then
        if not (first and done) then
          hs.notify.new(function() hs.application.launchOrFocus("Ghostty") end, {
            title = "Hive · Chief of Staff",
            informativeText = id .. (done and " · Assignment complete" or " · Your decision is needed"),
            soundName = hs.notify.defaultNotificationSound,
          }):send()
        end
        seen[id] = mark
        changed = true
      end
    end
  end
  if changed then hs.settings.set(key, seen) end
end

local function poll()
  if task or hs.fs.attributes(socket, "mode") ~= "socket" then return end
  local id = hs.host.uuid()
  local request = { v = 1, requestId = id, method = "issues", params = { ws = "hive" } }
  task = hs.task.new("/usr/bin/nc", function(code, stdout)
    task = nil
    if code ~= 0 then return end
    local reply = hs.json.decode(stdout)
    if reply and reply.requestId == id and type(reply.result) == "table" then
      update(reply.result)
    end
  end, { "-w", "3", "-U", socket })
  task:setInput(hs.json.encode(request) .. "\n")
  if not task:start() then task = nil end
end

M.timer = hs.timer.doEvery(10, poll)
poll()
return M
