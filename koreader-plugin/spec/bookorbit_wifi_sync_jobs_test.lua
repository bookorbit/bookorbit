-- How the plugin's syncs use the Wi-Fi session (#2709). A sync that waited for
-- a connection inside its turn in the queue held up every later sync when the
-- connection never came.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path

for _, name in ipairs({ "device", "dispatcher", "ui/widget/infomessage", "ui/widget/notification", "pluginshare",
    "libs/libkoreader-lfs", "ffi/sha2", "ffi/util", "bookorbit_annotations", "bookorbit_bookmarks", "bookorbit_api",
    "bookorbit_book_sync", "bookorbit_catalog", "bookorbit_highlight_summary", "bookorbit_lifecycle_outbox",
    "bookorbit_open_annotation_scheduler", "bookorbit_state", "bookorbit_state_manager", "bookorbit_stats_reader",
    "bookorbit_menu_pin", "bookorbit_sweep", "bookorbit_sidecar" }) do
    package.loaded[name] = {}
end
for _, name in ipairs({ "bookorbit_main_menu", "bookorbit_progress_sync", "bookorbit_updater", "bookorbit_activity" }) do
    package.loaded[name] = { install = function() end }
end
package.loaded["gettext"] = function(text) return text end
local job_errors = {}
package.loaded["logger"] = { dbg = function() end, err = function(...) table.insert(job_errors, table.concat({ ... }, " ")) end }
package.loaded["ui/trapper"] = { wrap = function(_, fn) fn() end, isWrapped = function() return true end }
package.loaded["ui/widget/container/widgetcontainer"] = { extend = function(_, value) return value end }
package.loaded["ui/uimanager"] = { nextTick = function(_, fn) fn() end, unschedule = function() end }

local scheduled = {}
package.loaded["ui/uimanager"].scheduleIn = function(_, _, fn) table.insert(scheduled, fn) end

local connected = false
package.loaded["ui/network/manager"] = { isConnected = function() return connected end }

-- Stands in for the Wi-Fi session: keeps what waits until the test connects.
local waiting, requests, holds, given_back, forgotten = {}, {}, 0, false, 0
local WifiSession = {
    willRerunWhenConnected = function(callback, opts)
        if connected then return false end
        table.insert(requests, opts and opts.manual == true)
        table.insert(waiting, callback)
        return true
    end,
    hold = function() holds = holds + 1; return function() holds = holds - 1 end end,
    forget = function() forgotten = forgotten + 1 end,
    isGivenBack = function() return given_back end,
}
function WifiSession.runWhenConnected(callback, opts)
    if not WifiSession.willRerunWhenConnected(callback, opts) then callback() end
end
package.loaded["bookorbit_wifi_session"] = WifiSession

local function connect()
    connected = true
    local callbacks = waiting
    waiting = {}
    for _, callback in ipairs(callbacks) do callback() end
end

local Plugin = dofile("koreader-plugin/bookorbit.koplugin/main.lua")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

local function newPlugin()
    connected, waiting, requests, scheduled = false, {}, {}, {}
    local ran = {}
    local plugin = setmetatable({ settings = {}, ran = ran }, { __index = Plugin })
    plugin.shouldSkipAutoSyncOffline = function() return false end
    plugin.apiOpts = function() return {} end
    plugin.exchangeAnnotationsForOpenBook = function(_, reason, retry_count)
        assertEqual(holds, 1, "Wi-Fi is held while a job runs")
        table.insert(ran, "highlights:" .. reason .. (retry_count and ":" .. retry_count or ""))
    end
    plugin.syncBookThenProgress = function(_, digest, run_book_sync)
        table.insert(ran, "book:" .. digest)
        run_book_sync(true)
    end
    return plugin
end
package.loaded["bookorbit_book_sync"].capture = function() return { digest = "d1" } end
package.loaded["bookorbit_book_sync"].run = function(opts) opts.on_finish(nil); return true end

-- A connection that never comes leaves the queue free.
local plugin = newPlugin()
local result
plugin:requestManualBookSync({ digest = "d1" }, { quiet = true, on_done = function(err) result = err or "synced" end })
assertEqual(plugin:getSyncCoordinator():isBusy(), false, "waiting for Wi-Fi does not hold the queue")
assertEqual(holds, 0, "or Wi-Fi")
assertEqual(#plugin.ran, 0, "and nothing has run yet")
waiting, connected = {}, true
plugin:requestAnnotationExchange("annotation_open")
assertEqual(plugin.ran[1], "highlights:annotation_open", "a later sync runs after a connection that never came")

-- Everything that waited runs, in the order it was asked for.
plugin = newPlugin()
result = nil
plugin:requestManualBookSync({ digest = "d1" }, { quiet = true, on_done = function(err) result = err or "synced" end })
plugin:requestAnnotationExchange("annotation_open")
plugin:requestAnnotationExchange("diagnostics_retry")
assertEqual(table.concat({ tostring(requests[1]), tostring(requests[2]), tostring(requests[3]) }, " "), "true false true",
    "only syncs the reader started count as started by hand")
connect()
assertEqual(result, "synced", "the book syncs once connected")
assertEqual(table.concat(plugin.ran, " "), "book:d1 highlights:annotation_open highlights:diagnostics_retry", "in order")
assertEqual(plugin:getSyncCoordinator():isBusy(), false, "and the queue empties")
assertEqual(holds, 0, "and Wi-Fi is released")

-- A book that cannot be read ends the sync before it is queued. The sheet that
-- started it has to hear of that, or it goes on saying "Syncing…".
plugin = newPlugin()
connected, result = true, nil
plugin.isLoggedIn = function() return true end
plugin.ui = { document = {} }
local toasts, readable = 0, package.loaded["bookorbit_book_sync"].capture
package.loaded["bookorbit_toast"] = { error = function() toasts = toasts + 1 end }
package.loaded["bookorbit_book_sync"].capture = function() return nil end
plugin:onBookOrbitSyncBook({ quiet = true, on_done = function(err) result = err or "synced" end })
assertEqual(result, "capture", "the sheet hears why")
plugin:onBookOrbitSyncBook()
assertEqual(toasts, 2, "and a sync started by a gesture still says so itself")
package.loaded["bookorbit_book_sync"].capture = readable

-- A highlight exchange that failed tries again a little later: Wi-Fi stays on
-- for that, and the retry keeps its count through the wait for a connection.
plugin = newPlugin()
plugin:scheduleOpenHighlightRetry("annotation_open", 1)
assertEqual(holds, 1, "Wi-Fi is held until the retry")
scheduled[1]()
assertEqual(holds, 0, "and released when it starts")
assertEqual(plugin:getSyncCoordinator():isBusy(), false, "a retry that waits for Wi-Fi does not hold the queue")
connect()
assertEqual(plugin.ran[1], "highlights:annotation_open:2", "it runs once connected, as the second retry")

-- The syncs the reader starts are marked as such, the others are not.
plugin = newPlugin()
plugin.isLoggedIn = function() return true end
package.loaded["bookorbit_sweep"].run = function() table.insert(plugin.ran, "sweep") return true end
plugin:requestSweep(true, "manual")
plugin:requestSweep(false, "auto")
plugin:requestLifecycleOutboxDrain("manual", true)
assertEqual(#requests, 3, "a library sync and a drain wait through the Wi-Fi session")
assertEqual(table.concat({ tostring(requests[1]), tostring(requests[2]), tostring(requests[3]) }, " "), "true false true", "by hand or not")

-- The open book's match comes back through the queue, with its options.
plugin = newPlugin()
local matches, pulls = 0, 0
plugin.isLoggedIn = function() return true end
plugin.ui = { document = { file = "/books/a.epub" } }
plugin.getDocumentDigest = function() return "d1" end
package.loaded["bookorbit_state_manager"].session = function()
    return { getBook = function() return nil end, setMatched = function() end, flush = function() end }
end
package.loaded["bookorbit_state"].isMatchFresh = function() return false end
package.loaded["bookorbit_state"].applyLibraryVersion = function() end
plugin.newClient = function()
    return { matchCheck = function()
        matches = matches + 1
        assertEqual(plugin:getSyncCoordinator():isBusy(), true, "the match runs in its turn")
        return { matches = { { hash = "d1" } } }
    end }
end
plugin.requestProgressPull = function() pulls = pulls + 1 end
plugin:requestOpenBookMatch("reader_ready", {})
assertEqual(plugin:getSyncCoordinator():isBusy(), false, "matching gives up its turn while it waits")
connect()
assertEqual(matches, 1, "matches once connected")
assertEqual(pulls, 1, "and pulls the position after it")
connected = false
plugin:requestOpenBookMatch("diagnostics", { skip_progress_pull = true })
assertEqual(requests[#requests], true, "a match retried from diagnostics is started by hand")
connect()
assertEqual(matches, 2, "it matches too")
assertEqual(pulls, 1, "and keeps its options")

-- Wi-Fi going off.
plugin = newPlugin()
local pushes = {}
plugin.requestProgressPush = function(_, _, _, source) table.insert(pushes, source) end
forgotten, given_back = 0, false
plugin:_onNetworkDisconnecting()
assertEqual(pushes[1], "network_disconnecting", "Wi-Fi turned off by the reader still gets a last push")
given_back = true
plugin:_onNetworkDisconnecting()
assertEqual(#pushes, 1, "Wi-Fi going off after a finished sync does not")
plugin:onNetworkDisconnecting()
assertEqual(forgotten, 3, "each ends the session, with auto sync off too")

assertEqual(job_errors[1], nil, "no job failed on the way")

-- Asking KOReader directly would leave Wi-Fi on after the sync. These do not
-- sync: browsing, sign-in, the connection test and the update check.
local direct = {}
for file in io.popen("ls koreader-plugin/bookorbit.koplugin/*.lua"):lines() do
    local handle = assert(io.open(file))
    local _, count = handle:read("*a"):gsub("NetworkMgr:%a+WhenConnected%(", "")
    handle:close()
    if count > 0 then table.insert(direct, file:match("([^/]+)$") .. "=" .. count) end
end
assertEqual(table.concat(direct, " "),
    "bookorbit_catalog.lua=1 bookorbit_main_menu.lua=1 bookorbit_signin_page.lua=2 bookorbit_updater.lua=1 main.lua=1",
    "every sync asks for Wi-Fi through the Wi-Fi session")

print("bookorbit_wifi_sync_jobs_test: ok")
