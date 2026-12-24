-- A rating or a status set in the catalog without a connection: written into
-- KOReader's record of the book and queued like the changes of a book just
-- closed, without passing on a position that is no longer the latest.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;koreader-plugin/spec/?.lua;koreader-plugin/spec/helpers/?.lua;" .. package.path

local real_time = os.time
local clock = real_time()
-- luacheck: ignore 122
os.time = function(at) return at and real_time(at) or clock end

local fixture = require("helpers/temp_filesystem").new()
local FakeSqlite = require("helpers/fake_sqlite")

local function copy(value)
    if type(value) ~= "table" then return value end
    local out = {}
    for key, item in pairs(value) do out[key] = copy(item) end
    return out
end

-- KOReader's records, by the book's file, and the plugin's own state file.
local sidecars = {}
local disk
package.loaded["datastorage"] = { getSettingsDir = function() return fixture.path end }
package.loaded["docsettings"] = {
    hasSidecarFile = function(_, file) return sidecars[file] ~= nil end,
    findSidecarFile = function(_, file) return sidecars[file] and file .. ".sdr" or nil end,
    open = function(_, file)
        local data = copy(sidecars[file] or {})
        return {
            readSetting = function(_, key) return data[key] end,
            saveSetting = function(_, key, value) data[key] = value end,
            makeTrue = function(_, key) data[key] = true end,
            flush = function() sidecars[file] = data end,
        }
    end,
}
package.loaded["luasettings"] = {
    open = function()
        local data = copy(disk)
        return {
            readSetting = function(_, key, default)
                if data[key] == nil then data[key] = default end
                return data[key]
            end,
            atomicFlush = function() disk = copy(data) return true end,
        }
    end,
}
package.loaded["libs/libkoreader-lfs"] = {
    attributes = function(path, attribute)
        if path:match("%.sdr$") then return attribute == "modification" and 5000 or nil end
        if path:match("^/path/to/library/") then return attribute == "mode" and "file" or nil end
        return fixture:attributes(path, attribute)
    end,
    dir = function(path) return fixture:list(path) end,
}
package.loaded["logger"] = { dbg = function() end, err = function() end, info = function() end, warn = function() end }
package.loaded["dump"] = function() return "{}" end
package.loaded["util"] = {}
package.loaded["ffi/util"] = { template = function(text) return text end, fsyncOpenedFile = function() end, fsyncDirectory = function() end }
package.loaded["gettext"] = setmetatable({}, { __call = function(_, text) return text end })
package.loaded["ui/widget/booklist"] = { setBookInfoCacheProperty = function() end }
package.loaded["ui/trapper"] = {}
package.loaded["ui/uimanager"] = { getElapsedTimeSinceBoot = function() return 0 end }
for _, name in ipairs({ "bookorbit_annotations", "bookorbit_api", "bookorbit_bookmarks", "bookorbit_highlight_summary", "bookorbit_sweep" }) do
    package.loaded[name] = {}
end
FakeSqlite.install(function(sql)
    if sql:find("FROM book WHERE md5", 1, true) then return FakeSqlite.resultSet({ { "42", "Dune", "Frank Herbert", "1700000000" } }) end
end)

local BookSync = require("bookorbit_book_sync")
local Outbox = require("bookorbit_lifecycle_outbox")
local Sidecar = require("bookorbit_sidecar")
local StateManager = require("bookorbit_state_manager")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        fixture:cleanup()
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

local BOOK, DIGEST = "/path/to/library/dune.epub", "abcdef0123456789"

-- The two methods as main.lua has them; the rest of it needs KOReader.
local main = assert(io.open("koreader-plugin/bookorbit.koplugin/main.lua", "rb"))
local source = main:read("*a")
main:close()
local BookOrbit = {}
local env = setmetatable({
    BookOrbit = BookOrbit, BookOrbitBookSync = BookSync, BookOrbitSidecar = Sidecar, BookOrbitStateManager = StateManager,
    Toast = { error = function() end }, _ = function(text) return text end,
}, { __index = _G })
for _, name in ipairs({ "enqueueLifecycleSnapshot", "saveBookState" }) do
    local chunk = assert(loadstring(assert(source:match("(function BookOrbit:" .. name .. "%(.-\nend)\n"), name .. " not found")))
    setfenv(chunk, env)
    chunk()
end

local boxes = 0
-- record: KOReader's record of the book. known: what the plugin has synced of it.
local function newPlugin(record, known)
    boxes = boxes + 1
    sidecars = { [BOOK] = record }
    disk = { books = known and { [DIGEST] = known } or {}, unmatched = {}, files = {}, statsRows = {}, global = {} }
    StateManager.reset()
    local outbox = Outbox.open{
        settings_dir = fixture.path .. "/" .. boxes,
        now = function() return 1000 + boxes end,
        write_file = function(content, path) return fixture:write(content, path) end,
        make_path = function(path) return fixture:makePath(path) end,
        list_dir = function(path) return fixture:list(path) end,
        attributes = function(path, attribute) return fixture:attributes(path, attribute) end,
        serialize = function(value) return fixture:serialize(value) end,
    }
    return setmetatable({
        settings = { annotation_sync = true },
        errors = {},
        getLifecycleOutbox = function() return outbox end,
        recordLifecycleOutboxError = function(self, err) table.insert(self.errors, err) end,
        recordSyncError = function() end,
        outbox = outbox,
    }, { __index = BookOrbit })
end

local function matched(fields)
    local book = { bookId = 1, fileId = 11, file = BOOK }
    for key, value in pairs(fields or {}) do book[key] = value end
    return book
end

local function queuedFor(plugin)
    local entry = plugin.outbox:queuedEntry(DIGEST, BOOK)
    return entry and entry.snapshot, entry
end

-- What the server is told once the queue is sent.
local function told(plugin)
    local snap = assert(queuedFor(plugin), "nothing is queued")
    return Sidecar.buildStatePayload(DIGEST, StateManager.getBook(DIGEST), {
        status = snap.status, status_modified = snap.status_modified, rating = snap.rating, review_note = snap.review_note,
    }) or {}
end

-- ---------------------------------------------------------- a closed book

local record = {
    percent_finished = 0.4, last_xpointer = "/body/p[4]",
    summary = { status = "reading", rating = 3, note = "Sand", modified = "2026-01-01" },
    annotations = { { drawer = "lighten", datetime = "2026-01-02 10:00:00", pos0 = "/1", pos1 = "/2", text = "Fear" } },
}
local plugin = newPlugin(copy(record), matched({ statusSyncedKnown = true, statusSynced = "reading", ratingSyncedKnown = true, ratingSynced = 3,
    reviewSyncedKnown = true, reviewSyncedNote = "Sand" }))
plugin:saveBookState(BOOK, { status_known = true, status = "complete" })
assertEqual(sidecars[BOOK].summary.status, "complete", "a status goes into KOReader's record of the book")
assertEqual(sidecars[BOOK].summary.rating .. sidecars[BOOK].summary.note, "3Sand", "which keeps the rest")
assertEqual(sidecars[BOOK].summary.modified, os.date("%Y-%m-%d"), "and says when")
local snap, entry = queuedFor(plugin)
assertEqual(snap.status .. snap.rating, "complete3", "and queued as the record now stands")
assertEqual(tostring(snap.percentage) .. tostring(snap.progress), "nilnil", "without the position, which was sent when the book closed")
assertEqual(entry.acknowledged.progress, true, "so none is sent again over what was read elsewhere since")
assertEqual(#snap.annotations .. snap.title .. snap.stats_ids[1], "1Dune42", "with what identifies the book, and its highlights")
assertEqual(snap.mtime_at_capture, nil, "but its record is not settled by that: how far it was read never reached the server")
local payload = told(plugin)
assertEqual(payload.status .. tostring(payload.rating) .. tostring(payload.reviewNote), "completenilnil", "the server is told what changed and nothing else")
assertEqual(payload.statusEditedAt .. tostring(payload.ratingEditedAt), clock .. "nil", "and when, to the second")

-- Changed again before it was sent: one entry, with both.
clock = clock + 60
plugin:saveBookState(BOOK, { rating_known = true, rating = 5 })
assertEqual(plugin.outbox:status().count, 1, "a second change joins the first")
payload = told(plugin)
assertEqual(payload.status .. payload.rating, "complete5", "and both reach the server")
assertEqual(payload.ratingEditedAt - payload.statusEditedAt, 60, "each with its own time")

-- One whose position the server has is settled as of the record's own time.
plugin = newPlugin(copy(record), matched({ progressPushedPct = 0.4004 }))
plugin:saveBookState(BOOK, { status_known = true, status = "complete" })
assertEqual(queuedFor(plugin).mtime_at_capture, 5000, "a position that was sent settles the record")
plugin = newPlugin(copy(record), matched({ progressPushedPct = 0.3 }))
plugin:saveBookState(BOOK, { status_known = true, status = "complete" })
assertEqual(queuedFor(plugin).mtime_at_capture, nil, "an older one does not")

-- A book closed offline has its position queued already; that one still goes.
plugin = newPlugin(copy(record), matched())
plugin.outbox:enqueue({ digest = DIGEST, file = BOOK, ts = 900, percentage = 0.7, progress = "/body/p[7]", status = "reading", annotations = {},
    stats_ids = { 17 }, title = "Queued", stats_identity_repaired = true }, { reason = "close", annotation_sync = true })
plugin:saveBookState(BOOK, { status_known = true, status = "abandoned" })
snap, entry = queuedFor(plugin)
assertEqual(plugin.outbox:status().count, 1, "a change after an offline read joins what is queued")
assertEqual(snap.percentage .. snap.progress .. snap.ts, "0.7/body/p[7]900", "whose position goes along, with its own time")
assertEqual(entry.acknowledged.progress, false, "still to be sent")
assertEqual(snap.status .. #snap.annotations, "abandoned1", "under what the record says now")
assertEqual(snap.title .. snap.stats_ids[1] .. tostring(snap.stats_identity_repaired), "Queued17true", "keeping the reading it was going to report")
assertEqual(snap.mtime_at_capture, nil, "and what the record holds beyond that position is still found later")

-- One that is being sent is left to finish.
plugin = newPlugin(copy(record), matched())
local sending = plugin.outbox:enqueue({ digest = DIGEST, file = BOOK, percentage = 0.7, progress = "/body/p[7]", annotations = {}, stats_ids = {} }, { reason = "close" })
plugin.outbox:markStarted(sending.id, sending.generation)
plugin:saveBookState(BOOK, { status_known = true, status = "complete" })
snap, entry = queuedFor(plugin)
assertEqual(tostring(entry.id ~= sending.id) .. snap.status .. tostring(snap.percentage), "truecompletenil", "the change waits behind it, on its own")

-- -------------------------------------------------- the reader's own word

-- What the reader sets is sent whatever this device last heard: the server may
-- have changed since, which is what the reader saw and changed back.
local unrated = { percent_finished = 0.4, summary = { status = "reading" } }
plugin = newPlugin(copy(unrated), matched())
plugin:saveBookState(BOOK, { rating_known = true })
payload = told(plugin)
assertEqual(tostring(payload.ratingCleared) .. payload.ratingEditedAt, "true" .. clock, "stars taken away reach the server from a device that never had them")
assertEqual(payload.statusModified, os.date("%Y-%m-%d"), "as of today, for a server that goes by the day")
plugin = newPlugin(copy(record), matched({ statusSyncedKnown = true, statusSynced = "reading", ratingSyncedKnown = true, ratingSynced = 3 }))
plugin:saveBookState(BOOK, { status_known = true, status = "reading" })
payload = told(plugin)
assertEqual(payload.status .. payload.statusEditedAt .. tostring(payload.rating), "reading" .. clock .. "nil", "so does a status this device already had")
assertEqual(sidecars[BOOK].summary.modified, os.date("%Y-%m-%d"), "and the record says that it was set today")
plugin:saveBookState(BOOK, { rating_known = true, rating = 3 })
assertEqual(told(plugin).rating .. "/" .. told(plugin).ratingEditedAt, "3/" .. clock, "and stars it already had")

-- Until the server has answered it, and only as long as the record agrees.
local function edits(book) return tostring(book.statusEdit and book.statusEdit.value) .. "/" .. tostring(book.ratingEdit and book.ratingEdit.value) end
local book = StateManager.getBook(DIGEST)
assertEqual(edits(book), "reading/3", "both are remembered with the book")
Sidecar.rememberUploadedState(book, {}, { status = "reading" })
assertEqual(edits(book), "nil/3", "a status the server took is settled")
Sidecar.rememberServerState(book, { rating_known = true, rating = 4 })
assertEqual(edits(book), "nil/nil", "and a rating it answered with its own")
Sidecar.rememberEdit(book, { status_known = true, status = "complete", rating_known = true }, 77)
payload = Sidecar.buildStatePayload(DIGEST, book, { status = "abandoned", status_modified = "2026-01-05", rating = 2 })
assertEqual(payload.status .. tostring(payload.statusEditedAt) .. payload.rating .. tostring(payload.ratingEditedAt), "abandonednil2nil",
    "a book changed in KOReader afterwards goes by the day again")
Sidecar.rememberUploadedState(book, {}, { ratingCleared = true })
assertEqual(edits(book), "complete/nil", "taking stars away is settled as well")
Sidecar.rememberEdit(nil, { status_known = true }, 77)

-- -------------------------------------------------- nothing to queue

plugin = newPlugin(copy(unrated), nil)
plugin:saveBookState(BOOK, { rating_known = true, rating = 5 })
assertEqual(sidecars[BOOK].summary.rating .. "/" .. plugin.outbox:status().count, "5/0",
    "a book the server does not know yet is changed in its record alone, where the next full sync finds it")
plugin = newPlugin(copy(unrated), matched())
fixture.fail_write = true
plugin:saveBookState(BOOK, { status_known = true, status = "complete" })
fixture.fail_write = false
assertEqual(sidecars[BOOK].summary.status, "complete", "and so is one that could not be queued")
assertEqual(plugin.errors[1], "injected_write_failure", "which the sync status tells of")

-- ------------------------------------------------- the book that is open

plugin = newPlugin(copy(record), matched())
local live = { summary = { status = "reading" } }
plugin.ui = {
    document = { file = BOOK },
    doc_settings = {
        readSetting = function(_, key) return live[key] end,
        saveSetting = function(_, key, value) live[key] = value end,
    },
}
plugin.getDocumentDigest = function() return DIGEST end
plugin.getLastPercent = function() return 0.9 end
plugin.getLastProgress = function() return "/body/p[9]" end
plugin:saveBookState(BOOK, { status_known = true, status = "complete" })
assertEqual(live.summary.status .. sidecars[BOOK].summary.status, "completereading", "the open book is changed where KOReader holds it, which writes the file itself")
snap = queuedFor(plugin)
assertEqual(snap.status .. snap.percentage .. snap.progress, "complete0.9/body/p[9]", "and queued with where it is now")
plugin.ui.document.file = "/path/to/library/other.epub"
plugin:saveBookState(BOOK, { status_known = true, status = "abandoned" })
assertEqual(live.summary.status .. sidecars[BOOK].summary.status, "completeabandoned", "with another book open, it is a closed one")

assertEqual(BookSync.captureClosed("/path/to/library/unread.epub", DIGEST), nil, "a book KOReader has no record of gives nothing to send")

fixture:cleanup()
print("bookorbit_save_book_state_test.lua: ok")
