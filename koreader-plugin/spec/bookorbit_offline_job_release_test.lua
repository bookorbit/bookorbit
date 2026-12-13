-- A job that needs Wi-Fi must not hold the sync coordinator while it waits.
-- KOReader drops the willRerunWhenConnected callback when the connection never
-- comes up, so a job that only finished from that callback wedged the
-- coordinator and every later progress pull for the open book queued forever.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path

local SyncCoordinator = require("bookorbit_sync_coordinator")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)))
    end
end

local function read(path)
    local file = assert(io.open(path, "r"))
    local text = file:read("*a")
    file:close()
    return text
end

local main = read("koreader-plugin/bookorbit.koplugin/main.lua")
local helper_src = assert(main:match("(function BookOrbit:deferJobUntilConnected.-\nend)\n"),
    "deferJobUntilConnected is defined in main.lua")

local connected = false
local pending_callbacks = {}
local NetworkMgr = {
    willRerunWhenConnected = function(_, callback)
        if connected then return false end
        table.insert(pending_callbacks, callback)
        return true
    end,
}

local BookOrbit = {}
local chunk = assert(loadstring("local BookOrbit, NetworkMgr = ...\n" .. helper_src))
chunk(BookOrbit, NetworkMgr)

local plugin = setmetatable({ coordinator = SyncCoordinator.new(), ran = {} }, { __index = BookOrbit })

function plugin:requestNetworkJob(name)
    self.coordinator:submit{
        family = name,
        async = true,
        run = function(done)
            if self:deferJobUntilConnected(done, function() self:requestNetworkJob(name) end) then return end
            table.insert(self.ran, name)
            done()
        end,
    }
end

function plugin:requestProgressPull()
    self.coordinator:submit{
        family = "progress_pull",
        async = true,
        run = function(done)
            table.insert(self.ran, "progress_pull")
            done()
        end,
    }
end

-- Opened offline: the match job asks for Wi-Fi, which never arrives (the
-- prompt is declined, or the connect fails, so KOReader drops the callback).
plugin:requestNetworkJob("match_open_book")
assertEqual(#pending_callbacks, 1, "the job asked to be rerun once connected")
assertEqual(plugin.coordinator:isBusy(), false, "the offline job released the coordinator")
pending_callbacks = {}

-- Later, Wi-Fi comes up by another route: the reconnect pull must run.
connected = true
plugin:requestProgressPull()
assertEqual(plugin.ran[1], "progress_pull", "a later progress pull is not stuck behind the offline job")

-- When KOReader does deliver the callback, the deferred job runs as a new job.
connected = false
plugin.ran = {}
plugin:requestNetworkJob("annotation_exchange")
connected = true
pending_callbacks[1]()
assertEqual(plugin.ran[1], "annotation_exchange", "the deferred job runs once connected")
assertEqual(plugin.coordinator:isBusy(), false, "and releases the coordinator afterwards")

print("bookorbit_offline_job_release_test.lua: ok")
