-- A sync that turned Wi-Fi on never told KOReader it was done with it, so
-- "Action when done with Wi-Fi" never ran and the radio stayed on (#2709).

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

local now, tasks, shown, windows, radio, settings, seamless, NetworkMgr
local Device = {}

local UIManager = {
    scheduleIn = function(_, delay, action) table.insert(tasks, { at = now + delay, action = action }) end,
    unschedule = function(_, action)
        for i = #tasks, 1, -1 do if tasks[i].action == action then table.remove(tasks, i) end end
    end,
    isWidgetShown = function(_, widget) return shown[widget] == true end,
    topdown_widgets_iter = function()
        local i = #windows + 1
        return function()
            i = i - 1
            return windows[i]
        end
    end,
}
local function openWindow(widget)
    table.insert(windows, widget)
    shown[widget] = true
end
local function closeWindow(widget)
    for i = #windows, 1, -1 do if windows[i] == widget then table.remove(windows, i) end end
    shown[widget] = nil
end

local function advance(seconds)
    local target = now + seconds
    while true do
        local next_index
        for i, task in ipairs(tasks) do
            if task.at <= target and (not next_index or task.at < tasks[next_index].at) then next_index = i end
        end
        if not next_index then break end
        local task = table.remove(tasks, next_index)
        now = task.at
        task.action()
    end
    now = target
end

-- KOReader's NetworkMgr, reduced to what decides who turned Wi-Fi on.
local function newNetwork(mode)
    radio = { on = false, connected = false, asked = 0, offs = 0, prompts = 0, given_back_seen = nil }
    return {
        isWifiOn = function() return radio.on end,
        isConnected = function() return radio.connected end,
        beforeWifiAction = function(self, callback)
            self.flag = true
            if self.pending_connection and mode ~= "asks" then return end
            radio.asked = radio.asked + 1
            if mode == "refuse" then return false end
            if mode == "asks" then
                if self.pending_connection then return end
                radio.questions = (radio.questions or 0) + 1
                local question = {}
                -- Toasts stay above a question that opens under them.
                local toast = windows[#windows] and windows[#windows].toast and table.remove(windows)
                openWindow(question)
                if toast then table.insert(windows, toast) end
                self.accept = function() self:connect(callback) closeWindow(question) end
                self.decline = function() closeWindow(question) end
                return
            end
            self:connect(callback)
        end,
        connect = function(self, callback)
            require("bookorbit_wifi_session").connecting()
            self.pending_connection = true
            UIManager:scheduleIn(3, function()
                radio.on, radio.connected = true, true
                callback()
                self.pending_connection, self.pending_connectivity_check = false, false
            end)
        end,
        setBeforeActionFlag = function(self) self.flag = true end,
        afterWifiAction = function(self)
            if not self.flag then return end
            self.flag = nil
            if settings.wifi_disable_action == "leave_on" then return end
            if settings.wifi_disable_action == "turn_off" then
                radio.given_back_seen = require("bookorbit_wifi_session").isGivenBack()
                radio.offs = radio.offs + 1
                radio.on, radio.connected = false, false
            else
                radio.prompts = radio.prompts + 1
            end
        end,
    }
end

G_reader_settings = { readSetting = function(_, key) return settings[key] end }
package.loaded["ui/uimanager"] = UIManager
Device.hasSeamlessWifiToggle = function() return seamless end
package.loaded["device"] = Device

local function fresh(disable_action, mode)
    now, tasks, shown, windows, seamless = 0, {}, {}, {}, true
    openWindow({ name = "reader" })
    Device.screen_saver_mode = false
    settings = { wifi_disable_action = disable_action, wifi_enable_action = mode ~= "asks" and "turn_on" or nil }
    NetworkMgr = newNetwork(mode)
    package.loaded["ui/network/manager"] = NetworkMgr
    package.loaded["bookorbit_wifi_session"] = nil
    return require("bookorbit_wifi_session")
end

local function count()
    local runs = { n = 0 }
    return runs, function() runs.n = runs.n + 1 end
end

-- Turned on by a sync, turned off after it.
local Wifi = fresh("turn_off")
local runs, run = count()
assertEqual(Wifi.willRerunWhenConnected(run), true, "waits while offline")
advance(3)
assertEqual(runs.n, 1, "runs once connected")
advance(11)
assertEqual(radio.offs, 0, "stays on through a pause between two parts of a sync")
advance(1)
assertEqual(radio.offs, 1, "goes off once the sync is done")
assertEqual(radio.given_back_seen, true, "the plugin can tell that follows from a finished sync")
assertEqual(#tasks, 0, "nothing keeps checking afterwards")

-- KOReader clears its own marker when the device sleeps.
Wifi = fresh("turn_off")
Wifi.willRerunWhenConnected(run)
advance(4)
NetworkMgr.flag = nil
advance(20)
assertEqual(radio.offs, 1, "still turned off after a sleep cleared KOReader's marker")

-- Wi-Fi somebody else turned on is left alone.
Wifi = fresh("turn_off")
radio.on, radio.connected = true, true
runs, run = count()
assertEqual(Wifi.willRerunWhenConnected(run, { manual = true }), false, "does not wait while connected")
Wifi.runWhenConnected(run, { manual = true })
assertEqual(runs.n, 1, "runs at once")
advance(60)
assertEqual(radio.offs, 0, "Wi-Fi that was already on stays on")

Wifi = fresh("turn_off")
radio.on = true
Wifi.willRerunWhenConnected(run)
advance(60)
assertEqual(radio.offs, 0, "a radio that was on without a network stays on")

Wifi = fresh("turn_off")
NetworkMgr.pending_connectivity_check = true
Wifi.willRerunWhenConnected(run)
advance(60)
assertEqual(radio.offs, 0, "a connection KOReader is restoring stays on")

Wifi = fresh("turn_off")
NetworkMgr.pending_connection = true
Wifi.willRerunWhenConnected(run)
NetworkMgr.pending_connection = false
radio.on, radio.connected = true, true
advance(60)
assertEqual(radio.offs, 0, "so does one the reader is making")

-- "Do you want to turn on Wi-Fi?" stays open while Wi-Fi comes on another way.
Wifi = fresh("turn_off", "asks")
Wifi.willRerunWhenConnected(run, { manual = true })
advance(5)
radio.on, radio.connected = true, true
NetworkMgr.accept()
advance(60)
assertEqual(radio.offs, 0, "a late answer does not claim it")
Wifi = fresh("turn_off", "asks")
Wifi.willRerunWhenConnected(run, { manual = true })
advance(5)
NetworkMgr.accept()
advance(3 + 12)
assertEqual(radio.offs, 1, "Wi-Fi the answer did turn on goes off")

Wifi = fresh("turn_off")
seamless = false
Wifi.willRerunWhenConnected(run, { manual = true })
advance(60)
assertEqual(radio.offs, 0, "where Wi-Fi is switched in the system's settings it stays on")

-- Work in progress keeps it on, however long it takes.
Wifi = fresh("turn_off")
local release
Wifi.willRerunWhenConnected(function() release = Wifi.hold() end)
advance(300)
assertEqual(radio.offs, 0, "on for as long as a sync runs")
release()
release()
advance(8)
local release_next = Wifi.hold()
advance(300)
assertEqual(radio.offs, 0, "work that follows holds it too, though the last was released twice")
release_next()
advance(9)
assertEqual(radio.offs, 0, "and starts the wait again")
advance(4)
assertEqual(radio.offs, 1, "off after the last of it")

-- The link dropped with the radio still on, and another sync is reconnecting:
-- turning Wi-Fi off would cancel that connection and lose the sync.
Wifi = fresh("turn_off")
Wifi.willRerunWhenConnected(run)
advance(8)
radio.connected = false
NetworkMgr.pending_connection = true
advance(60)
assertEqual(radio.offs, 0, "a connection being made is not cut off")
radio.connected, NetworkMgr.pending_connection = true, false
advance(14)
assertEqual(radio.offs, 1, "off once that is done with")

-- "Prompt" and "Leave on".
Wifi = fresh(nil)
Wifi.willRerunWhenConnected(run)
advance(120)
assertEqual(radio.prompts, 0, "an automatic sync never asks")
assertEqual(#tasks, 0, "and stops checking")

Wifi = fresh("prompt")
Wifi.willRerunWhenConnected(run, { manual = true })
advance(3 + 4)
assertEqual(radio.prompts, 1, "a sync the reader started asks")
advance(120)
assertEqual(radio.prompts, 1, "once")
assertEqual(radio.on, true, "and leaves Wi-Fi to the answer")
assertEqual(Wifi.isGivenBack(), true, "an answer much later still follows from the finished sync")
Wifi.hold()()
assertEqual(Wifi.isGivenBack(), false, "unless something synced since")

Wifi = fresh("prompt")
Wifi.willRerunWhenConnected(run, { manual = true })
advance(4)
Device.screen_saver_mode = true
advance(120)
assertEqual(radio.prompts, 0, "does not ask over the sleep screen")
assertEqual(#tasks, 0, "or keep checking while asleep")

Wifi = fresh("prompt")
Wifi.willRerunWhenConnected(run)
Wifi.willRerunWhenConnected(run, { manual = true })
advance(3 + 4)
assertEqual(radio.prompts, 1, "asks when the reader synced while an automatic sync was connecting")

Wifi = fresh("prompt")
Wifi.willRerunWhenConnected(function() release = Wifi.hold() end)
advance(4)
Wifi.willRerunWhenConnected(run, { manual = true })
release()
advance(4)
assertEqual(radio.prompts, 1, "asks when the reader synced on the connection an automatic sync made")

Wifi = fresh("leave_on")
Wifi.willRerunWhenConnected(run, { manual = true })
advance(120)
assertEqual(radio.offs + radio.prompts, 0, "Leave on leaves it on")

-- The position goes up once the reader answers Jump or Stay.
Wifi = fresh("turn_off")
local question = {}
Wifi.willRerunWhenConnected(run, { manual = true })
advance(3)
shown[question] = true
Wifi.holdForAnswer(question)
advance(300)
assertEqual(radio.offs, 0, "on while the question is open")
shown[question] = nil
advance(12)
assertEqual(radio.offs, 1, "off after the answer")

-- The catalog open on top of it.
Wifi = fresh("turn_off")
local catalog = {}
shown[catalog] = true
Wifi.browsingStarted(catalog)
Wifi.willRerunWhenConnected(run, { manual = true })
advance(3 + 100)
assertEqual(radio.offs, 0, "on while the reader is browsing")
Wifi.hold()()
advance(100)
assertEqual(radio.offs, 0, "each page starts the wait again")
advance(22)
assertEqual(radio.offs, 1, "off when the catalog is left alone")

Wifi = fresh("turn_off")
shown[catalog] = true
Wifi.browsingStarted(catalog)
Wifi.willRerunWhenConnected(run, { manual = true })
advance(10)
Wifi.browsingEnded(catalog)
shown[catalog] = nil
advance(12)
assertEqual(radio.offs, 1, "off soon after the catalog closes")

Wifi = fresh("prompt")
shown[catalog] = true
Wifi.browsingStarted(catalog)
Wifi.willRerunWhenConnected(run, { manual = true })
advance(600)
assertEqual(radio.prompts, 0, "does not ask over the catalog")
Wifi.browsingEnded(catalog)
shown[catalog] = nil
advance(6)
assertEqual(radio.prompts, 1, "asks once it closes")

Wifi = fresh("prompt")
shown[catalog] = true
Wifi.browsingStarted(catalog)
Wifi.willRerunWhenConnected(run, { manual = true })
advance(20)
radio.on = false
advance(2)
radio.on = true
Wifi.browsingEnded(catalog)
shown[catalog] = nil
advance(60)
assertEqual(radio.prompts, 0, "does not ask about Wi-Fi the catalog turned on again")

-- Turned off meanwhile: the next connection is not the sync's.
Wifi = fresh("turn_off")
Wifi.willRerunWhenConnected(run)
advance(4)
Wifi.forget()
advance(60)
assertEqual(radio.offs, 0, "Wi-Fi switched off and on by the reader stays on")

Wifi = fresh("turn_off")
Wifi.willRerunWhenConnected(run)
advance(4)
radio.on = false
advance(2)
radio.on = true
advance(60)
assertEqual(radio.offs, 0, "so does a new connection after the radio dropped out")

-- KOReader runs only the first of two requests made while it connects.
Wifi = fresh("turn_off")
local first_runs, first = count()
local second_runs, second = count()
Wifi.willRerunWhenConnected(first, { manual = true })
assertEqual(Wifi.willRerunWhenConnected(second, { manual = true }), true, "a second sync waits too")
advance(3)
assertEqual(first_runs.n, 1, "the first runs")
assertEqual(second_runs.n, 1, "and so does the second")
assertEqual(radio.asked, 1, "on one connection")

-- One sync asks for Wi-Fi more than once; the reader is asked once.
for _, toast in ipairs({ false, { toast = true } }) do
    Wifi = fresh("turn_off", "asks")
    if toast then openWindow(toast) end
    first_runs, first = count()
    second_runs, second = count()
    Wifi.willRerunWhenConnected(first)
    assertEqual(Wifi.willRerunWhenConnected(second, { manual = true }), true, "the second part waits for the same answer")
    assertEqual(radio.questions, 1, "one question for both")
    NetworkMgr.accept()
    Wifi.willRerunWhenConnected(second)
    advance(3)
    assertEqual(first_runs.n, 1, "the first part runs after the answer")
    assertEqual(second_runs.n, 2, "and so do the second and one that came while connecting")
    assertEqual(radio.questions, 1, "still on one question")
    advance(12)
    assertEqual(radio.offs, 1, "and Wi-Fi goes off after them")
end

Wifi = fresh("turn_off", "asks")
runs, run = count()
Wifi.willRerunWhenConnected(run)
Wifi.willRerunWhenConnected(run)
NetworkMgr.decline()
advance(60)
assertEqual(runs.n, 0, "declining drops both")
Wifi.willRerunWhenConnected(run, { manual = true })
assertEqual(radio.questions, 2, "and the next sync asks again")
NetworkMgr.accept()
advance(3)
assertEqual(runs.n, 1, "running only what was asked for since")

-- A window that was open before is not mistaken for the question.
Wifi = fresh("turn_off", "asks")
runs, run = count()
NetworkMgr.pending_connection = true
Wifi.willRerunWhenConnected(run)
NetworkMgr.pending_connection = false
Wifi.willRerunWhenConnected(run)
assertEqual(radio.questions, 1, "a request KOReader ignored does not swallow the next")
NetworkMgr.accept()
advance(3)
assertEqual(runs.n, 1, "which runs")

-- A connection that never came leaves nothing behind.
Wifi = fresh("turn_off", "refuse")
runs, run = count()
Wifi.willRerunWhenConnected(run, { manual = true })
advance(60)
assertEqual(runs.n, 0, "nothing runs without a connection")
assertEqual(#tasks, 0, "and nothing is left checking")
radio.on, radio.connected = true, true
advance(60)
assertEqual(radio.offs, 0, "Wi-Fi the reader then turns on stays on")
radio.on, radio.connected = false, false
Wifi.willRerunWhenConnected(run)
assertEqual(radio.asked, 2, "the next sync asks again")

print("bookorbit_wifi_session_test: ok")
