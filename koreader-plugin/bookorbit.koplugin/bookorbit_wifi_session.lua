--[[--
Gives back the Wi-Fi a sync turned on.

KOReader applies "Action when done with Wi-Fi" only when whoever asked for the
connection says it is done with it. Syncs ask through this module, which
remembers whether the sync is what turned Wi-Fi on and, once nothing is using
it any more, hands it to KOReader to turn off or to ask about.

The connection outlives the plugin instance that asked for it (closing a book
replaces the reader's instance with the file browser's), so the state here
belongs to the module. Wi-Fi that was already on, that the reader turned on, or
that browsing the catalog turned on is never touched.
]]

-- KOReader's modules load on first use: specs load the API client without them.
local function network() return require("ui/network/manager") end
local function uiManager() return require("ui/uimanager") end

local CHECK_INTERVAL = 2
-- Longer than the plugin's own pauses between two parts of a sync, so Wi-Fi
-- does not go off and straight back on.
local IDLE_SECONDS = 12
-- Browsing goes quiet between two pages for much longer than a sync does.
local BROWSING_IDLE_SECONDS = 120
local PROMPT_IDLE_SECONDS = 4

local WifiSession = {}

-- The connection a sync turned on, until it is given back: { idle, manual }.
local session
-- Work waiting for a connection that was asked for here.
local waiting
local holds = 0
-- Open widgets that need the connection: "question" ends in a request once it
-- is answered, "browsing" sends one whenever the reader taps.
local widgets = setmetatable({}, { __mode = "k" })
-- Given back to KOReader, and no sync has used it since.
local given_back = false

local function isOpen(kind)
    for widget, widget_kind in pairs(widgets) do
        if widget_kind == kind and uiManager():isWidgetShown(widget) then return true end
    end
    return false
end

local function giveBack()
    session = nil
    given_back = true
    local NetworkMgr = network()
    -- KOReader forgets who asked for the connection when the device sleeps.
    NetworkMgr:setBeforeActionFlag()
    NetworkMgr:afterWifiAction()
end

local function isBusy()
    local NetworkMgr = network()
    -- Turning Wi-Fi off cancels a connection that is still being made, and with
    -- it whatever waits for that.
    return holds > 0 or isOpen("question") or NetworkMgr.pending_connection or NetworkMgr.pending_connectivity_check
end

local check

local function checkLater()
    uiManager():unschedule(check)
    uiManager():scheduleIn(CHECK_INTERVAL, check)
end

check = function()
    if not session then return end
    if not network():isWifiOn() then
        session = nil
        return
    end
    if isBusy() then
        session.idle = 0
        return checkLater()
    end

    session.idle = session.idle + CHECK_INTERVAL
    local browsing = isOpen("browsing")
    local limit
    if G_reader_settings:readSetting("wifi_disable_action") == "turn_off" then
        limit = browsing and BROWSING_IDLE_SECONDS or IDLE_SECONDS
    elseif not session.manual or require("device").screen_saver_mode then
        -- KOReader would ask. An automatic sync must not interrupt reading, and
        -- nobody can answer over the sleep screen.
        session = nil
        return
    elseif browsing then
        session.idle = 0
        return checkLater()
    else
        limit = PROMPT_IDLE_SECONDS
    end
    if session.idle < limit then return checkLater() end
    giveBack()
end

-- Whether a connection asked for now is the sync's own doing. Where Wi-Fi can
-- only be switched in the system's settings (Android), giving it back would open
-- them over the book.
local function turnsWifiOn()
    local NetworkMgr = network()
    return require("device"):hasSeamlessWifiToggle()
        and not NetworkMgr:isWifiOn()
        and not NetworkMgr.pending_connectivity_check
end

local function topWindow()
    for widget in uiManager():topdown_widgets_iter() do
        if not widget.toast then return widget end
    end
end

-- NetworkMgr:beforeWifiAction, returning the question whether to turn Wi-Fi on
-- if that is what it showed. KOReader keeps no reference to it.
local function askForWifi(callback)
    local action = G_reader_settings:readSetting("wifi_enable_action")
    local asks = action ~= "turn_on" and action ~= "ignore"
    local before = asks and topWindow()
    network():beforeWifiAction(callback)
    local after = asks and topWindow()
    return after ~= before and after or nil
end

local function isStillWaiting()
    return waiting and (network().pending_connection
        or waiting.question and uiManager():isWidgetShown(waiting.question))
end

-- NetworkMgr:willRerunWhenConnected for a sync. opts.manual: the reader started
-- it, so KOReader may ask about Wi-Fi afterwards.
function WifiSession.willRerunWhenConnected(callback, opts)
    local manual = opts ~= nil and opts.manual == true
    if network():isConnected() then
        if session and manual then session.manual = true end
        return false
    end

    -- One sync can ask several times. KOReader would show its question again for
    -- each, and drops every request but the first while it connects.
    if isStillWaiting() then
        waiting.manual = waiting.manual or manual
        table.insert(waiting, callback)
        return true
    end

    -- turns_on is settled again once KOReader starts connecting: it may ask first.
    local batch = { callback, manual = manual, turns_on = turnsWifiOn() }
    waiting = batch
    batch.question = askForWifi(function()
        if waiting == batch then waiting = nil end
        if batch.turns_on then
            given_back = false
            session = { idle = 0, manual = batch.manual }
            checkLater()
        elseif session and batch.manual then
            session.manual = true
        end
        for _, run in ipairs(batch) do run() end
    end)
    return true
end

function WifiSession.runWhenConnected(callback, opts)
    if not WifiSession.willRerunWhenConnected(callback, opts) then callback() end
end

-- Keeps Wi-Fi on until the returned function is called.
function WifiSession.hold()
    holds = holds + 1
    given_back = false
    if session then session.idle = 0 end
    local released = false
    return function()
        if released then return end
        released = true
        holds = holds - 1
        if session then session.idle = 0 end
    end
end

-- Keeps Wi-Fi on while a question whose answer sends a request is open.
function WifiSession.holdForAnswer(widget)
    if widget then widgets[widget] = "question" end
end

function WifiSession.browsingStarted(widget)
    widgets[widget] = "browsing"
end

function WifiSession.browsingEnded(widget)
    widgets[widget] = nil
    if session then session.idle = 0 end
end

-- KOReader is about to turn Wi-Fi on. While it asked whether to, Wi-Fi may have
-- come on another way.
function WifiSession.connecting()
    if waiting then waiting.turns_on = turnsWifiOn() end
end

-- Wi-Fi is being turned off, by anyone: the next connection is a new one.
function WifiSession.forget()
    session = nil
end

-- Whether Wi-Fi going off now follows from a finished sync: KOReader turning it
-- off, or the reader answering its question.
function WifiSession.isGivenBack()
    return given_back
end

return WifiSession
