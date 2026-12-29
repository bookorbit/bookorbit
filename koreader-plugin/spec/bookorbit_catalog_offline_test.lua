-- The catalog without a connection: when this device answers instead of the
-- server, what it says about a book, what it keeps for later, and how the store
-- behind it is filled while there is a connection anyway.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;koreader-plugin/spec/?.lua;" .. package.path
require("helpers/other_time_zones")()

local scheduler = require("helpers/fake_scheduler").new()
local real_time = os.time
local clock = real_time()
-- luacheck: ignore 122
os.time = function(at) return at and real_time(at) or clock end

local connected = true
local maps_ready = true
local sidecars, props = {}, {}
-- What the plugin has exchanged with the server about each file, by its path.
local synced = {}
local extracted = 0
local history = {}
local asked_about = {}

package.loaded["gettext"] = setmetatable({}, { __call = function(_, text) return text end })
package.loaded["ffi/util"] = { template = function(text) return text end }
package.loaded["util"] = { trim = function(text) return text:match("^%s*(.-)%s*$") end }
package.loaded["document/documentregistry"] = {}
package.loaded["bookorbit_board_data"] = {}
package.loaded["ui/uimanager"] = {
    scheduleIn = function(_, delay, callback) scheduler:scheduleIn(delay, callback) end,
    tickAfterNext = function(_, callback) scheduler:nextTick(callback) end,
}
package.loaded["ui/network/manager"] = { isConnected = function() return connected end }
package.loaded["bookorbit_state_manager"] = {
    hasOnDeviceMaps = function() return maps_ready end,
    onDeviceMaps = function() maps_ready = true end,
    lastExchange = function(path) return synced[path] end,
}
package.loaded["bookorbit_sidecar"] = {
    sidecarMtime = function(path) return sidecars[path] and sidecars[path].mtime end,
    extract = function(path)
        extracted = extracted + 1
        return sidecars[path]
    end,
    positionSent = function(percent, sent) return percent == nil or sent ~= nil and math.abs(percent - sent) <= 0.001 end,
}
package.loaded["readhistory"] = { hist = history }
package.loaded["docsettings"] = {
    hasSidecarFile = function(_, path) return props[path] ~= nil end,
    open = function(_, path) return { readSetting = function() return props[path] end } end,
}
package.loaded["bookorbit_waiting_sheet"] = {
    open = function(_, books) table.insert(asked_about, books) end,
}
require("bookorbit_catalog_util")
local OfflineLibrary = require("bookorbit_offline_library")
local Capabilities = require("bookorbit_capabilities")
local FakeStore = require("helpers/fake_offline_store")
local installOffline = require("helpers/offline_catalog")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

local function ids(books)
    local out = {}
    for _, book in ipairs(books or {}) do table.insert(out, tostring(type(book) == "table" and book.id or book)) end
    return table.concat(out, ",")
end

local function iso(at) return os.date("!%Y-%m-%dT%H:%M:%S.000Z", at) end

local accounts = 0

-- A catalog with everything the mixin calls. log is what it did, in order. What
-- the one before it still had scheduled is dropped with it.
local function newCatalog(opts)
    opts = opts or {}
    scheduler.pending = {}
    accounts = accounts + 1
    local catalog = {
        settings = opts.settings or {},
        stack = {},
        current_context = opts.context or { kind = "dashboard" },
        on_device = {},
        on_device_generation = 1,
        log = {},
        fetches = {},
        connections = 0,
        retries = {},
        client = { server_url = "https://books.example.com", username = "reader" .. accounts, getPluginVersion = function() end },
        _manager = {
            saved = {},
            drains = {},
            saveBookState = function(self, path, state) table.insert(self.saved, { path = path, state = state }) end,
            requestLifecycleOutboxDrain = function(self, reason) table.insert(self.drains, reason) end,
            getSyncCoordinatorStatus = function(self) return { pending_count = self.pending or 0, current = self.running } end,
        },
    }
    for id, path in pairs(opts.here or {}) do catalog.on_device[id] = path end
    local function note(name)
        return function(self, ...) table.insert(self.log, { name = name, ... }) end
    end
    for _, name in ipairs({ "loadDashboardRoot", "refreshCurrent", "listReload", "updateItems", "showBookPage", "showSectionPage",
        "showShelvesPage", "showSearchPage", "bulkStart", "markStackDirty" }) do
        catalog[name] = note(name)
    end
    function catalog:runConnected(fn)
        self.connections = self.connections + 1
        fn()
    end
    function catalog:fetch(message, fn, fetch_opts)
        table.insert(self.fetches, { message = message, invisible = fetch_opts and fetch_opts.invisible })
        if self.on_fetch then self:on_fetch() end
        if self.fetch_error then return nil, self.fetch_error end
        return fn()
    end
    function catalog:showRetry(err, retry) table.insert(self.retries, { err = err, retry = retry }) end
    function catalog:persistSetting(key, value) self.settings[key] = value end
    function catalog:refreshOnDevice()
        if not maps_ready then return false end
        return true
    end
    function catalog:onDeviceBookPath(book) return self.on_device[book.id] end
    function catalog:isOnDevice(book) return self.on_device[book.id] ~= nil end
    function catalog:detailReadPath(detail)
        for _, file in ipairs(detail.files or {}) do
            if file.here then return file.here end
        end
    end
    function catalog:supportedFiles(detail) return detail.files or {} end
    function catalog:nextDownloadFile(files) return files[1] end
    function catalog:bulkChooseFile(item) return item.files[1] end
    function catalog:fileDisplaySize(file) return file.sizeBytes end
    function catalog:detailRelatedBooks(detail) return detail.related or {} end
    function catalog.dashboardBooks(dashboard) return dashboard.continueReading end
    function catalog:dashboardMode() return self.current_context.kind == "dashboard" end
    function catalog:detailMode() return self.current_context.kind == "detail" end
    function catalog:boardIsTopmost() return self.covered ~= true end
    function catalog:isBulkSelectionActive() return self.selecting == true end
    function catalog:thumbnailName(book) return book.hasCover and (book.author_photo and "a" or "") .. book.id .. ".jpg" or nil end
    function catalog:listPhotoBook(entry)
        if entry.hasPhoto then return { id = entry.authorId, hasCover = true, author_photo = true } end
    end
    function catalog:cachedThumbnailPath(book) return (self.covers_here or {})[book.id] end
    function catalog:keepCovers(batch)
        table.insert(self.log, { name = "covers", ids(batch) })
        if self.cover_result == "interrupted" then return nil end
        return self.cover_result ~= false
    end
    function catalog:listEnsureCapabilities()
        if opts.capabilities then Capabilities.remember(self.client, { capabilities = opts.capabilities }) end
    end
    function catalog:listKind(context) return context.params.seriesId and "seriespage" or "books" end
    function catalog:listView() return "list" end
    function catalog:listCapacity() return 2 end
    function catalog:listDefaultSort() return "title" end
    function catalog:effectiveOrder(query) return query.order or "asc" end
    function catalog:bulkBooksSource(books, label)
        local source = { label = label, books = books, ids = {} }
        for _, book in ipairs(books) do table.insert(source.ids, book.id) end
        return source
    end
    return installOffline(catalog)
end

local function did(catalog)
    local names = {}
    for _, call in ipairs(catalog.log) do table.insert(names, call.name) end
    return table.concat(names, ",")
end

-- ------------------------------------------------- is the server out of reach

local catalog = newCatalog()
assertEqual(catalog:isOffline(), false, "with a connection the catalog is online")
connected = false
assertEqual(catalog:isOffline(), true, "without one it is offline")
connected = true
for _, err in ipairs({ "timeout", "network_error", "invalid_json", "closed", 502, 503, 504, 520, 522, 530 }) do
    catalog = newCatalog()
    assertEqual(catalog:noteUnreachable(err), true, tostring(err) .. " means the server is out of reach")
    assertEqual(catalog:isOffline(), true, "so after " .. tostring(err) .. " this device answers")
end
catalog = newCatalog()
assertEqual(catalog:noteUnreachable(nil), true, "a request that says nothing about why it failed did not get through")
local no_default = "Could not load the EPUB delivery default from BookOrbit. Reconnect and retry, or choose a variant for this download."
for _, err in ipairs({ "cancelled", "response_too_large", "body_too_large", "incomplete_series", no_default, 400, 401, 403, 404, 409, 429, 500, 501, 505, 519, 531 }) do
    catalog = newCatalog()
    assertEqual(catalog:noteUnreachable(err), false, tostring(err) .. " is not the server being out of reach")
    assertEqual(catalog:isOffline(), false, "and " .. tostring(err) .. " leaves the catalog online")
end
catalog = newCatalog()
catalog:noteUnreachable("timeout")
clock = clock + 59
assertEqual(catalog:isOffline(), true, "for a minute it is not asked again")
clock = clock + 1
assertEqual(catalog:isOffline(), false, "after that it is")

-- ---------------------------------------------------------- who answers

local answers, asks
local function askWith(target, opts)
    answers, asks = 0, 0
    target.connections = 0
    target:askOrAnswer(function() asks = asks + 1 end, function() answers = answers + 1 end, opts)
    return asks .. "/" .. answers .. "/" .. target.connections
end
catalog = newCatalog()
assertEqual(askWith(catalog), "1/0/1", "online the server is asked")
connected = false
assertEqual(askWith(catalog), "0/1/0", "offline this device answers, and no connection is asked for")
assertEqual(askWith(catalog, { push = true }), "0/1/0", "whatever else the page was opened with")
assertEqual(askWith(catalog, { connect = false }), "0/1/0", "also when connecting was said not to be wanted")
assertEqual(askWith(catalog, { connect = true }), "1/0/1", "a reader who asked for the server gets a connection")
assertEqual(askWith(catalog, { dashboard_source_index = "board" }), "1/0/1", "and so does picking a shelf for Home, which needs the whole library")
connected = true
catalog:noteUnreachable("timeout")
assertEqual(askWith(catalog), "0/1/0", "a server that just did not answer is not asked")
assertEqual(askWith(catalog, { connect = true }), "1/0/1", "unless the reader says so")
assertEqual(catalog:isOffline(), false, "which counts as a new try for the pages after it too")

local function failWith(err, opts)
    local target = newCatalog()
    local answered = 0
    local retry = function() end
    target:requestFailed(err, opts, function() answered = answered + 1 end, retry)
    if target.retries[1] then
        assertEqual(target.retries[1].err, err, "a retry names what went wrong")
        assertEqual(target.retries[1].retry, retry, "and repeats the same request")
    end
    return answered .. "/" .. #target.retries
end
assertEqual(failWith("timeout"), "1/0", "an unanswered request is answered here")
assertEqual(failWith(503), "1/0", "one a proxy turned away as well")
assertEqual(failWith(403), "0/1", "a refusal is shown, with a retry")
assertEqual(failWith(429), "0/1", "so is a server that wants fewer requests")
assertEqual(failWith("cancelled"), "0/0", "one the reader cancelled is left alone")
assertEqual(failWith("timeout", { connect = true }), "0/1", "a reader who asked for the server is told it did not answer")
assertEqual(failWith("timeout", { dashboard_source_index = "board" }), "0/1", "and a page this device cannot answer says so")

catalog = newCatalog()
assertEqual(catalog:showsOffline(), false, "online a page of the server's is not marked")
assertEqual(catalog:showsOffline({ answered_here = true }), true, "one this device answered is, until it is loaded again")
connected = false
assertEqual(catalog:showsOffline({}), true, "and offline every page is")
connected = true

-- The Offline button.
local function connectOn(context)
    local target = newCatalog({ context = context })
    target:noteUnreachable("timeout")
    target:connectNow()
    assertEqual(target:isOffline(), false, "the Offline button gives the server another try")
    return target.log
end
local log = connectOn({ kind = "dashboard" })
assertEqual(#log .. log[1].name .. tostring(log[1][1]) .. tostring(log[1][2].connect), "1loadDashboardRoottruetrue", "it loads Home again from the server")
log = connectOn({ kind = "detail" })
assertEqual(#log .. log[1].name .. tostring(log[1][1].connect), "1refreshCurrenttrue", "or the book's page")
log = connectOn({ kind = "books" })
assertEqual(#log .. log[1].name .. tostring(log[1][1].connect) .. log[1][1].page, "1listReloadtrue1", "or the list, from its first page")

-- --------------------------------------------- a connection comes and goes

local function reconnectOn(context, change)
    local target = newCatalog({ context = context })
    connected = false
    if change then change(target) end
    connected = true
    target:onNetworkConnected()
    assertEqual(#target.log, 0, "the connection is given a moment")
    scheduler:advance(1)
    return target
end
catalog = reconnectOn({ kind = "dashboard" })
assertEqual(did(catalog), "loadDashboardRoot", "Home is loaded")
assertEqual(catalog.log[1][2].invisible, true, "behind what it shows")
assertEqual(catalog.log[1][2].connect, nil, "without asking for a connection that has gone again")
assertEqual(catalog._manager.drains[1], "network_connected", "and what was set offline goes out")
catalog = reconnectOn({ kind = "detail", stale = true })
assertEqual(did(catalog), "refreshCurrent", "a book page from this device is loaded from the server")
assertEqual(catalog.log[1][1].invisible, true, "behind what it shows")
assertEqual(did(reconnectOn({ kind = "detail" })), "updateItems", "one from the server is only drawn again, without the mark")
catalog = reconnectOn({ kind = "books", answered_here = true })
assertEqual(did(catalog), "listReload", "a list this device answered is loaded from the server")
assertEqual(catalog.log[1][1].page, 1, "from its first page, since it is another list there")
assertEqual(did(reconnectOn({ kind = "books" })), "updateItems", "a list from the server stays where it is")
assertEqual(did(reconnectOn({ kind = "books", answered_here = true, list_sheet = { kind = "sort" } })), "updateItems",
    "a list under an open sheet is not pulled away")
assertEqual(did(reconnectOn({ kind = "books", answered_here = true }, function(target) target.selecting = true end)), "updateItems",
    "nor one books are being picked from")
assertEqual(did(reconnectOn({ kind = "dashboard" }, function(target) target.connected_jobs = 1 end)), "",
    "a page that is loading already is not loaded twice")
assertEqual(did(reconnectOn({ kind = "dashboard" }, function(target) target.catalog_closed = true end)), "", "a closed catalog does nothing")
assertEqual(catalog:isOffline(), false, "a server that was out of reach is tried at once")

-- The Offline button brings the connection up itself: the page it then loads is
-- not loaded a second time when KOReader announces it.
local function announcedAfter(seconds, context)
    local target = newCatalog({ context = context })
    connected = false
    target.runConnected = function(_, fn)
        connected = true
        fn()
    end
    target:askOrAnswer(function() end, nil, { connect = true })
    clock = clock + seconds
    target:onNetworkConnected()
    scheduler:advance(1)
    return target
end
catalog = announcedAfter(0, { kind = "dashboard" })
assertEqual(did(catalog), "", "Home is left as the button loaded it")
assertEqual(#catalog._manager.drains .. tostring(catalog.offline_fill ~= nil), "1true", "but what was set offline goes out, and the store is filled")
assertEqual(did(announcedAfter(5, { kind = "books", answered_here = true })), "", "a list too, when the announcement takes a while")
assertEqual(did(announcedAfter(6, { kind = "dashboard" })), "loadDashboardRoot", "a connection that comes later is another one")

catalog = newCatalog()
catalog:onNetworkConnected()
connected = false
scheduler:advance(1)
assertEqual(did(catalog), "", "a connection that went again loads nothing")
catalog:onNetworkDisconnected()
assertEqual(did(catalog), "updateItems", "losing it marks the page as offline")
catalog.catalog_closed = true
catalog:onNetworkDisconnected()
assertEqual(did(catalog), "updateItems", "unless the catalog is closed")
connected = true

-- ------------------------------------------------- the books that are here

local DUNE, OMENS, BARE = "/path/to/library/dune.epub", "/path/to/library/omens.epub", "/path/to/library/Bare Book.epub"
local function described(id, title, fields)
    local entry = { id = id, title = title, titleKey = OfflineLibrary.sortKey(title), authors = {}, formats = { "epub" },
        authorEntries = {}, seriesEntries = {}, collectionIds = {}, smartScopeIds = {} }
    for key, value in pairs(fields or {}) do entry[key] = value end
    return entry
end
local fetched_at = clock - 1000
catalog = newCatalog({ here = { [1] = DUNE, [2] = OMENS, [3] = BARE } })
catalog:offlineStore():putBooks({
    described(1, "Dune", { readStatus = "reading", progressPercentage = 40, rating = 3, lastReadAt = "2026-01-01T00:00:00.000Z" }),
    described(9, "Left this device"),
}, nil, fetched_at)
-- Book 2 is known only from its page, as with a server that cannot describe one.
catalog:offlineStore():putDetails({ { id = 2, title = "Good Omens", authors = { "Terry Pratchett", "Neil Gaiman" }, seriesId = 5, seriesName = "Omens",
    seriesIndex = "1", seriesMembers = { { id = 2 }, { id = 77 } }, collections = { { id = 8 } }, formats = { "epub" }, readStatus = "unread" } }, "audioless_epub")
props[BARE] = { title = "The Bare Book", authors = "Someone Else" }

local list, by_id = catalog:offlineBooks()
table.sort(list, function(a, b) return a.id < b.id end)
assertEqual(ids(list), "1,2,3", "every book on this device is there, and no other")
assertEqual(by_id[1].progressPercentage .. by_id[1].readStatus .. by_id[1].rating, "40reading3", "as the server described it")
assertEqual(by_id[2].authorKey, "terrypratchett", "or from its page, with the keys the lists sort by")
assertEqual(by_id[2].seriesEntries[1].id .. "/" .. by_id[2].seriesEntries[1].position .. "/" .. by_id[2].seriesEntries[1].bookCount, "5/1/2", "its series")
assertEqual(by_id[2].collectionIds[1], 8, "and collections")
assertEqual(by_id[3].title .. "/" .. by_id[3].authors[1], "The Bare Book/Someone Else", "or from the file alone")
assertEqual(select(2, catalog:offlineBooks()), by_id, "they are worked out once")

-- Read on this device since: KOReader's record wins, until the server says more.
sidecars[DUNE] = { mtime = fetched_at + 10, percent_finished = 0.75, status = "complete", rating = 5 }
history[1] = { file = DUNE, time = fetched_at + 20 }
assertEqual(catalog:knownBook(1), nil, "nothing on screen knows the book")
catalog:forgetOfflineBooks()
local dune = select(2, catalog:offlineBooks())[1]
assertEqual(dune.progressPercentage .. dune.readStatus .. dune.rating, "75read5", "what was read, marked and rated here since is shown")
assertEqual(dune.lastReadAt, iso(fetched_at + 20), "with when it was opened")
assertEqual(catalog:offlineStore():books()[1].entry.progressPercentage, 40, "the kept copy stays what the server said")
local function duneAfter(record, server, exchanged)
    synced[DUNE] = exchanged or synced[DUNE]
    if server then catalog:offlineStore():putBooks({ described(1, "Dune", server) }, nil, fetched_at) end
    record.mtime = record.mtime or fetched_at
    sidecars[DUNE] = record
    catalog.local_records = nil
    catalog:forgetOfflineBooks()
    return select(2, catalog:offlineBooks())[1]
end
dune = duneAfter({ status = "abandoned", rating = 3 })
assertEqual(dune.readStatus .. dune.progressPercentage, "on_hold40", "paused, without a page read")
assertEqual(duneAfter({ mtime = fetched_at - 1, percent_finished = 0.1 }).progressPercentage, 40, "a record from before the server answered is older")

-- KOReader keeps whole stars, and none at all until it is told of a rating.
assertEqual(duneAfter({ percent_finished = 0.5 }).rating, 3, "a rating this device was never told of stays")
synced[DUNE] = { ratingSynced = 3 }
assertEqual(duneAfter({ percent_finished = 0.5 }).rating, nil, "one it was told of and has no more was taken away here")
synced[DUNE] = {}
assertEqual(duneAfter({ rating = 3 }, { rating = 3.5 }).rating, 3.5, "half a star the server has is not lost to the whole ones here")
assertEqual(duneAfter({ rating = 4 }, { rating = 3.5 }).rating, 4, "a rating given here is shown")
assertEqual(duneAfter({ rating = 2 }, {}).rating, 2, "also where the server had none")
synced = {}

-- KOReader has one word for several of the server's: the finer one stays.
for server, here in pairs({ rereading = "reading", skimmed = "complete", abandoned = "abandoned", on_hold = "abandoned" }) do
    assertEqual(duneAfter({ status = here }, { readStatus = server }).readStatus, server, server .. " is not made coarser by this device's " .. here)
end

-- What is older than the server's answer was sent before it, unless it was not:
-- the plugin knows what it has exchanged.
local LONG_AGO, LATELY = iso(fetched_at - 500), iso(fetched_at - 50)
local was = { readStatus = "reading", progressPercentage = 40, rating = 3, lastReadAt = LONG_AGO, statusUpdatedAt = LONG_AGO }
local lately = { readStatus = "reading", progressPercentage = 40, rating = 3, lastReadAt = LATELY, statusUpdatedAt = LATELY }
local function told(fields)
    local out = { sidecarMtime = 1, progressPushedPct = 0.4, statusSynced = "reading", ratingSynced = 3 }
    for key, value in pairs(fields or {}) do out[key] = value end
    return out
end
local function shows(book) return book.readStatus .. "/" .. book.progressPercentage .. "/" .. tostring(book.rating) end
local BEFORE = fetched_at - 100
history[1].time = BEFORE - 10
dune = duneAfter({ mtime = BEFORE, percent_finished = 0.75, status = "complete", rating = 5 }, was, told())
assertEqual(shows(dune), "read/75/5", "what has not been sent still counts")
assertEqual(dune.lastReadAt, iso(BEFORE - 10), "with when that was read")
assertEqual(shows(duneAfter({ mtime = BEFORE, percent_finished = 0.75, status = "complete", rating = 3 }, lately, told())), "reading/40/3",
    "but not once the server has heard something later from elsewhere")
dune = duneAfter({ mtime = BEFORE, percent_finished = 0.4004, status = "reading", rating = 3 }, { readStatus = "read", progressPercentage = 90, rating = 4 }, told())
assertEqual(shows(dune) .. tostring(dune.lastReadAt), "read/90/4nil", "nor what was sent, over what the server has now")
assertEqual(shows(duneAfter({ mtime = BEFORE, percent_finished = 0.4, status = "reading" }, was, told())), "reading/40/nil", "stars taken away here count as not sent")
assertEqual(shows(duneAfter({ mtime = BEFORE, percent_finished = 0.4, status = "reading" }, was, { sidecarMtime = 1, progressPushedPct = 0.4 })), "reading/40/3",
    "unless this device was never told of any")
local reads = extracted
duneAfter({ mtime = BEFORE, percent_finished = 0.75, status = "complete" }, was, told({ sidecarMtime = BEFORE }))
assertEqual(extracted, reads, "a record that was exchanged as it is does not have to be read")
assertEqual(shows(duneAfter({ mtime = BEFORE, percent_finished = 0.75 }, was, {})), "reading/75/3", "one never exchanged is")

-- What was set by hand waits for the server, whatever the record's own time.
local function edited(status, rating, at) return told({ sidecarMtime = BEFORE, statusEdit = status and { value = status, at = at }, ratingEdit = rating and { value = rating.stars, at = at } }) end
local settled = { mtime = BEFORE, percent_finished = 0.4, status = "reading", rating = 3 }
assertEqual(shows(duneAfter(settled, lately, edited("complete", { stars = 5 }, BEFORE + 5))), "read/40/5", "a book open in the reader has it before its record does")
assertEqual(shows(duneAfter(settled, lately, edited("abandoned", nil, BEFORE + 5))), "on_hold/40/3", "each on its own")
assertEqual(shows(duneAfter(settled, lately, edited(nil, {}, BEFORE + 5))), "reading/40/nil", "stars taken away as well")
assertEqual(shows(duneAfter(settled, { readStatus = "read", progressPercentage = 40, rating = 1 }, edited("reading", { stars = 3 }, BEFORE - 5))), "reading/40/3",
    "the record says it once it has been written")
settled.status = "complete"
settled.mtime = BEFORE + 1
assertEqual(shows(duneAfter(settled, was, edited("reading", nil, BEFORE - 5))), "read/40/3", "and what the reader app made of it later")
reads = extracted
catalog:forgetOfflineBooks()
catalog:offlineBooks()
assertEqual(extracted, reads, "a record is read again only when its file has changed")
synced, sidecars[DUNE] = {}, nil

-- The server's own pages show what it has not been told yet.
synced[DUNE] = edited("complete", { stars = 5 }, clock)
synced[OMENS] = edited(nil, {}, clock)
local from_server = { { id = 1, readStatus = "reading", rating = 3 }, { id = 2, readStatus = "unread", rating = 2 }, { id = 99, readStatus = "read", rating = 1 } }
catalog:withUnsentChanges(from_server)
assertEqual(from_server[1].readStatus .. from_server[1].rating, "read5", "a page the server sent has the changes on their way to it")
assertEqual(from_server[2].readStatus .. tostring(from_server[2].rating), "unreadnil", "each on its own")
assertEqual(from_server[3].readStatus .. from_server[3].rating, "read1", "a book that is not here has none")
catalog:withUnsentChanges(nil)
synced = {}

catalog.on_device[4] = "/path/to/library/new.epub"
assertEqual(#catalog:offlineBooks(), 3, "the books are kept while the ones here are the same")
catalog.on_device_generation = 2
assertEqual(#catalog:offlineBooks(), 4, "and worked out again when they change")

-- Home, saved some time ago, counts from when it was saved.
sidecars[DUNE] = { mtime = clock - 100, percent_finished = 0.5 }
synced[DUNE] = { sidecarMtime = clock - 100 }
local shown = { id = 1, progressPercentage = 40 }
assertEqual(catalog:withDeviceProgress(shown, clock - 200).progressPercentage, 50, "read here since Home was saved")
assertEqual(catalog:withDeviceProgress(shown, clock - 50).progressPercentage, 40, "and not since")
assertEqual(shown.progressPercentage, 40, "without touching the saved Home")
assertEqual(catalog:withDeviceProgress({ id = 99, progressPercentage = 7 }, clock - 200).progressPercentage, 7, "a book that is not here has no record")

-- Its row of books being read is this device's by now: what was read here since
-- comes first, and what was finished here is left out.
local NEW, OLD, DONE = "/path/to/library/new.epub", "/path/to/library/old.epub", "/path/to/library/done.epub"
catalog = newCatalog({ here = { [1] = DUNE, [2] = OMENS, [4] = NEW, [5] = OLD, [6] = DONE } })
catalog:offlineStore():putBooks({
    described(1, "Dune", { readStatus = "reading", progressPercentage = 40 }), described(2, "Good Omens", { readStatus = "reading", progressPercentage = 5 }),
    described(4, "Started here"), described(5, "Read long ago", { readStatus = "reading", lastReadAt = iso(clock - 9000) }), described(6, "Finished here"),
}, nil, clock - 1000)
sidecars = {
    [OMENS] = { mtime = clock - 100, percent_finished = 1, status = "complete" },
    [DUNE] = { mtime = clock - 300, percent_finished = 0.6, status = "reading" },
    [NEW] = { mtime = clock - 200, percent_finished = 0.1, status = "reading" },
    [DONE] = { mtime = clock - 50, percent_finished = 1, status = "complete" },
}
for index, opened in ipairs({ { OMENS, 100 }, { DUNE, 300 }, { NEW, 200 }, { DONE, 50 } }) do history[index] = { file = opened[1], time = clock - opened[2] } end
local saved_row = { { id = 80, progressPercentage = 9, readStatus = "reading" }, { id = 2, readStatus = "reading" }, { id = 1, progressPercentage = 40, readStatus = "reading" },
    { id = 81, readStatus = "reading" } }
local row = catalog:deviceContinueReading(saved_row, clock - 1000)
assertEqual(ids(row), "4,1,80,81", "read here since, latest first, then the others as they were")
assertEqual(row[2].progressPercentage, 60, "with how far they are now")
assertEqual(ids(catalog:deviceContinueReading(saved_row, clock - 10)), "80,2,1,81", "a Home saved after all that knows better, and is as it was")
assertEqual(ids(catalog:deviceContinueReading(nil, clock - 1000)), "4,1", "a Home that had none shows what is read here")
assertEqual(ids(saved_row), "80,2,1,81", "the saved Home is left alone")
-- KOReader opens a book before it writes its record of it, so what the server
-- last said can be all there is, without a word on when it was read.
sidecars = {}
catalog:offlineStore():putBooks({ described(4, "Started here", { readStatus = "reading" }) }, nil, clock - 10)
catalog.on_device_generation = catalog.on_device_generation + 1
catalog:forgetOfflineBooks()
assertEqual(ids(catalog:deviceContinueReading({}, clock - 1000)), "2,4,1", "books opened since are in the order they were opened")
history[3].time = history[2].time
assertEqual(ids(catalog:deviceContinueReading({}, clock - 1000)), "2,1,4", "and two opened at once keep one order")
local finding = newCatalog()
assertEqual(ids(finding:deviceContinueReading(saved_row, clock - 1000)), "80,2,1,81", "while the books here are still being found it is shown as it is")
assertEqual(finding.offline_entries, nil, "and nothing waits for them")
for index = #history, 1, -1 do history[index] = nil end
sidecars = {}

maps_ready = false
catalog:offlineBooks()
assertEqual(maps_ready, true, "a page that has to be answered here waits for the books to be found")

-- The covers that are never dropped: of the books here, their authors, and the ones waiting.
catalog = newCatalog()
catalog:offlineStore():putBooks({ described(1, "Dune", { hasCover = true, authorEntries = { { id = 11, name = "Frank Herbert", hasPhoto = true }, { id = 12, name = "B" } } }), described(2, "Plain") })
catalog:offlineStore():addWaiting({ id = 3, hasCover = true })
local names = {}
for name in pairs(catalog:offlineCoverNames()) do table.insert(names, name) end
table.sort(names)
assertEqual(table.concat(names, ","), "1.jpg,3.jpg,a11.jpg", "covers of the books here and waiting are named, with their authors' photos")

-- -------------------------------------------------------------- the pages

catalog = newCatalog({ here = { [1] = DUNE, [2] = OMENS, [3] = BARE } })
local series = { id = 5, name = "Saga", sortKey = "saga", position = 1, bookCount = 4 }
local author = { id = 11, name = "Ann Author", sortKey = "author, ann" }
catalog:offlineStore():putBooks({
    described(1, "Cherry", { libraryId = 1, seriesEntries = { series }, seriesId = 5, authorEntries = { author }, authors = { "Ann Author" } }),
    described(2, "Apple", { libraryId = 1 }), described(3, "Banana", { libraryId = 1, readStatus = "read" }),
})
catalog:offlineStore():setMeta("shelves", { libraries = { { id = 1, name = "Fiction" }, { id = 2, name = "Comics" } }, collections = {}, smartScopes = {} })
connected = false
catalog:showOfflineBooks({ page = 1, size = 50, excludeIds = "1", not_on_device_filter = true }, "All books")
local call = catalog.log[1]
assertEqual(ids(call[1].items) .. "/" .. call[1].total, "2,3/3", "a list is a screen of the books here, in the default sort")
assertEqual(call[2].sort .. call[2].order .. tostring(call[2].size) .. tostring(call[2].excludeIds), "titleascnilnil", "as a request without the server's own fields")
assertEqual(call[2].not_on_device_filter, true, "keeping what it asked, for when the server is back")
assertEqual(call[3] .. tostring(call[4]), "All bookstrue", "on a page of its own")
assertEqual(tostring(call[5].answered_here) .. call[5].device_books .. tostring(call[5].not_on_device_filter), "true3false", "marked as this device's")
catalog.log = {}
catalog:showOfflineBooks({ seriesId = 5 }, "Saga", false)
assertEqual(catalog.log[1][1].size .. tostring(catalog.log[1][4]), "3false", "a series comes whole, to be paged by its page")
catalog.log = {}
catalog:showOfflineSection("authors", { sort = "name", page = 1 })
assertEqual(catalog.log[1].name .. catalog.log[1][1] .. ids(catalog.log[1][2].items) .. catalog.log[1][4].device_books, "showSectionPageauthorsAnn Author3", "authors of the books here")
catalog:showOfflineSection("series", {})
assertEqual(ids(catalog.log[2][2].items), "Saga", "and series")
catalog:showOfflineShelves({ replace = true })
assertEqual(ids(catalog.log[3][1].libraries) .. "/" .. catalog.log[3][3].empty_shelves, "1/1", "shelves, with how many are empty here")
catalog:showOfflineSearch("ann", { scope = "books" })
assertEqual(catalog.log[4][1] .. ids(catalog.log[4][2].books) .. tostring(catalog.log[4][4].answered_here), "ann1true", "and a search")
assertEqual(ids(catalog:offlineLibraries()) .. catalog:offlineLibraries()[1].title, "1,2Fiction", "the filter offers the libraries the server named")
assertEqual(catalog:offlineHasDates(), true, "a server that described the books sent their dates")
local undescribed = newCatalog()
assertEqual(tostring(undescribed:offlineHasDates()) .. #undescribed:offlineLibraries(), "false0", "one that did not leaves both out")
connected = true

-- -------------------------------------------------------- a book's page

catalog = newCatalog({ here = { [1] = DUNE } })
catalog:offlineStore():putBooks({ described(1, "Dune", { readStatus = "unread" }) }, nil, fetched_at)
local page = { id = 1, title = "Dune", description = "Sand.", readStatus = "reading", progressPercentage = 20, updatedAt = "v1", formats = { "epub" } }
catalog:cacheBookDetail(page)
assertEqual(catalog:cachedBookDetail(1).description, "Sand.", "a page the server sent is kept")
assertEqual(catalog:offlineStore():books()[1].entry.readStatus, "reading", "and the lists follow what it says")
catalog:cacheBookDetail({ id = 50, title = "Elsewhere" })
assertEqual(catalog:cachedBookDetail(50).title, "Elsewhere", "a page of a book that is not here is kept too")
assertEqual(catalog:offlineStore():books()[50], nil, "but does not put it among the books here")
catalog:cacheBookDetail(nil)
catalog:cacheBookDetail({ title = "No id" })
local since_page = catalog:offlineStore():books()[1].entry.statusUpdatedAt
assertEqual(since_page, iso(clock), "a status that is another one was set by now")
clock = clock + 5
catalog:cacheBookDetail(page)
assertEqual(catalog:offlineStore():books()[1].entry.statusUpdatedAt, since_page, "one that stays the same keeps its time")
synced[DUNE] = { ratingEdit = { value = 5, at = clock } }
local rated = { id = 1, title = "Dune", readStatus = "reading", rating = 2, updatedAt = "v1", formats = { "epub" } }
catalog:cacheBookDetail(rated)
assertEqual(rated.rating .. "/" .. catalog:cachedBookDetail(1).rating, "5/2", "the page shows a rating on its way to the server, which is not kept as the server's")
synced = {}

-- What the server takes while the reader looks on is known offline as well.
catalog:cacheBookDetail(page)
catalog:offlineBooks()
clock = clock + 5
catalog:rememberChange({ id = 1, title = "Another title", readStatus = "read", progressPercentage = 100, rating = 4 })
entry = catalog:offlineStore():books()[1].entry
assertEqual(entry.readStatus .. entry.progressPercentage .. entry.rating .. entry.title, "read1004Dune", "a change the server took is kept, and nothing else")
assertEqual(entry.statusUpdatedAt, iso(clock), "with its time")
assertEqual(catalog:cachedBookDetail(1).readStatus .. catalog:cachedBookDetail(1).description, "readSand.", "on the kept page as well")
assertEqual(catalog.offline_entries, nil, "and the lists are worked out again")
catalog:rememberChange({ id = 51, readStatus = "read" })
assertEqual(tostring(catalog:cachedBookDetail(51)) .. tostring(catalog:offlineStore():books()[51]), "nilnil", "a book nothing is kept of stays that way")
catalog:cacheBookDetail(page)

sidecars[DUNE] = { mtime = clock + 1, percent_finished = 0.9, status = "reading", rating = 4 }
catalog:forgetOfflineBooks()
local detail = catalog:offlineDetail(1)
assertEqual(detail.description .. detail.progressPercentage .. detail.rating, "Sand.904", "offline it is the kept page, with what was done here since")
assertEqual(catalog:offlineDetail(50).title, "Elsewhere", "a page read before opens again, here or not")
assertEqual(catalog:offlineDetail(51), nil, "a book nothing here knows has none")

-- One that is only in a list opens with what the list says.
catalog.current_context = { kind = "books", books = { { id = 60, title = "In a list", formats = { "epub", "pdf" }, hasCover = true } } }
detail = catalog:offlineDetail(60)
assertEqual(detail.title .. #detail.files .. detail.files[1].format .. detail.files[1].role, "In a list2epubprimary", "a book from a list has that much")
assertEqual(catalog.current_context.books[1].files, nil, "without changing the list")
catalog.current_context = { kind = "detail", detail = { id = 1, related = { { id = 61, title = "Related" } } }, list = { books = { { id = 62, title = "Beside it" } } } }
catalog.stack = { { context = { kind = "dashboard", dashboard = { continueReading = { { id = 63, title = "On Home" } } } } },
    { context = { kind = "section", entries = { { previewBooks = { { id = 64, title = "In a preview" } } } } } } }
for id, title in pairs({ [61] = "Related", [62] = "Beside it", [63] = "On Home", [64] = "In a preview" }) do
    assertEqual(catalog:offlineDetail(id).title, title, "a book on any page underneath is known: " .. title)
    assertEqual(#catalog:offlineDetail(id).files, 0, "and one without formats has no files made up")
end
catalog:waitForBook({ id = 65, title = "Asked for", formats = { "epub" } })
assertEqual(catalog:offlineDetail(65).title, "Asked for", "so is one that is waiting")
sidecars = {}
catalog = newCatalog({ here = { [3] = BARE } })
assertEqual(catalog:offlineDetail(3).title .. catalog:offlineDetail(3).files[1].format, "The Bare Bookepub", "and one known only by its file")
catalog.on_device_files = { [300] = DUNE, [301] = BARE }
assertEqual(catalog:offlineDetail(3).files[1].id, 301, "whose file is the one here")
catalog:offlineStore():putBooks({ described(3, "The Bare Book", { formats = { "PDF", "EPUB" } }) }, nil, fetched_at)
catalog:forgetOfflineBooks()
detail = catalog:offlineDetail(3)
assertEqual(tostring(detail.files[1].id) .. detail.files[2].id, "nil301", "of its formats only the one that is here is given a file")

-- Pages an earlier version kept in the settings file move to the store.
local function legacy(account)
    return { ["https://books.example.com|" .. account .. "|audioless_epub|7"] = { detail = { id = 7, title = "Kept before" } },
        ["https://books.example.com|" .. account .. "|original|7"] = { detail = { id = 7, title = "With audio" } },
        ["https://books.example.com|someone|audioless_epub|8"] = { detail = { id = 8, title = "Not theirs" } },
        ["https://books.example.com|" .. account .. "|audioless_epub|9"] = "broken" }
end
catalog = newCatalog({ settings = {} })
catalog.settings.catalog_detail_cache = legacy(catalog.client.username)
assertEqual(catalog:cachedBookDetail(7).title, "Kept before", "a page kept by an earlier version is still there")
assertEqual(catalog:offlineStore():detail(7, "original").title, "With audio", "in each delivery")
assertEqual(catalog:cachedBookDetail(8), nil, "another account's is not taken over")
assertEqual(catalog.settings.catalog_detail_cache, nil, "and the settings file is rid of them")
catalog = newCatalog()
catalog.settings.catalog_detail_cache = legacy(catalog.client.username)
FakeStore.new("https://books.example.com|" .. catalog.client.username).fails = true
catalog:offlineStore()
assertEqual(catalog.settings.catalog_detail_cache ~= nil, true, "pages that could not be moved are not thrown away")

-- ----------------------------------------------------- status and rating

local function save(change, opts, target_detail)
    opts = opts or {}
    opts.here = opts.here or { [1] = DUNE }
    local target = newCatalog(opts)
    local saved_detail = target_detail or { id = 1, readStatus = "unread", rating = 2 }
    return target:saveOffline(saved_detail, change), target._manager.saved, saved_detail
end
for status, here in pairs({ reading = "reading", on_hold = "abandoned", read = "complete" }) do
    local ok, saved, after = save({ status = status })
    assertEqual(ok, true, status .. " can be set offline")
    assertEqual(#saved .. saved[1].path, "1" .. DUNE, "in the record of the book's file")
    assertEqual(tostring(saved[1].state.status_known) .. saved[1].state.status, "true" .. here, "in KOReader's word for it")
    assertEqual(saved[1].state.rating_known, nil, "leaving the rating alone")
    assertEqual(after.readStatus .. after.rating, status .. "2", "and the page shows it")
    assertEqual(newCatalog().offlineSettable(status), true, status .. " is offered")
end
for _, status in ipairs({ "want_to_read", "unread", "abandoned", "rereading", "skimmed" }) do
    local ok, saved, after = save({ status = status })
    assertEqual(tostring(ok) .. #saved .. after.readStatus, "false0unread", status .. " has no word there, so nothing is written")
    assertEqual(newCatalog().offlineSettable(status), false, status .. " is not offered")
end
local ok, saved, after = save({ rating = 4 })
assertEqual(tostring(ok) .. tostring(saved[1].state.rating_known) .. saved[1].state.rating, "truetrue4", "a rating is written")
assertEqual(tostring(saved[1].state.status_known) .. after.rating .. after.readStatus, "nil4unread", "leaving the status alone")
ok, saved, after = save({ rating = false })
assertEqual(tostring(ok) .. tostring(saved[1].state.rating_known) .. tostring(saved[1].state.rating) .. tostring(after.rating), "truetruenilnil", "or cleared")
ok, saved, after = save({ rating = 4 }, { here = { [5] = OMENS } })
assertEqual(tostring(ok) .. #saved .. after.rating, "false02", "a book that is not here has no record to write to")
ok, saved = save({ rating = 4 }, { here = { [1] = DUNE } }, { id = 1, files = { { here = "/path/to/library/other edition.epub" } } })
assertEqual(tostring(ok) .. saved[1].path, "true/path/to/library/other edition.epub", "the file the page opens is the one that is rated")
catalog = newCatalog({ here = { [1] = DUNE } })
catalog:offlineBooks()
catalog:saveOffline({ id = 1 }, { status = "read" })
assertEqual(catalog.offline_entries, nil, "the lists are worked out again with it")
catalog._manager = nil
assertEqual(catalog:saveOffline({ id = 1 }, { status = "read" }), false, "without the plugin there is nothing to write with")

-- ------------------------------------------------------- waiting for a book

catalog = newCatalog({ here = { [1] = DUNE } })
connected = false
assertEqual(catalog:waitForBook({ id = 70, title = "Later", authors = { "A" }, formats = { "epub" }, hasCover = true, coverVersion = "v", updatedAt = "u",
    description = "Long", files = { { format = "epub", sizeBytes = 1234 } } }), true, "a book can be asked for")
clock = clock + 1
catalog:waitForBook({ id = 71, title = "Also later" })
assertEqual(ids(catalog:waitingBooks()), "70,71", "in the order they were asked for")
local waiting = catalog:waitingBooks()[1]
assertEqual(waiting.title .. waiting.sizeBytes .. waiting.coverVersion .. tostring(waiting.description), "Later1234vnil", "with what its row shows and no more")
assertEqual(catalog:waitingBooks()[2].sizeBytes, nil, "a size nobody gave is not made up")
assertEqual(tostring(catalog:isWaiting(70)) .. tostring(catalog:isWaiting(1)), "truefalse", "and each says that it waits")
catalog:stopWaitingFor({ 70 })
assertEqual(ids(catalog:waitingBooks()), "71", "until it is not wanted any more")
catalog.on_device[71] = "/path/to/library/later.epub"
assertEqual(ids(catalog:waitingBooks()), "", "or has arrived, however it did")
assertEqual(#catalog:offlineStore():waiting(), 0, "for good")
catalog:offlineStore().fails = true
assertEqual(catalog:waitForBook({ id = 72 }), false, "one that could not be kept says so")

-- Home asks about them once each time the catalog is opened.
local function waitingCatalog()
    asked_about = {}
    local target = newCatalog()
    target:offlineStore():addWaiting({ id = 70 })
    target:offlineStore():addWaiting({ id = 71 })
    return target
end
connected = true
catalog = waitingCatalog()
catalog:askAboutWaiting()
catalog:askAboutWaiting()
assertEqual(#asked_about, 0, "the question waits until Home is painted")
scheduler:advance(0)
assertEqual(#asked_about .. ids(asked_about[1]), "170,71", "and is asked once, for all of them")
catalog:askAboutWaiting()
scheduler:advance(0)
assertEqual(#asked_about, 1, "drawing Home again does not ask again")
assertEqual(ids(catalog:waitingBooks()), "70,71", "books left for later stay waiting")
catalog:waitForBook({ id = 72 })
catalog:askAboutWaiting()
scheduler:advance(0)
assertEqual(#asked_about .. "/" .. #asked_about[#asked_about], "2/3", "asking for another one asks again")
catalog = waitingCatalog()
connected = false
catalog:askAboutWaiting()
scheduler:advance(0)
assertEqual(#asked_about, 0, "offline there is nothing to ask")
connected = true
catalog:askAboutWaiting()
connected = false
scheduler:advance(0)
connected = true
assertEqual(#asked_about .. tostring(catalog.waiting_asked), "0nil", "nor when the connection went before Home was painted, which leaves the question open")
catalog:askAboutWaiting()
scheduler:advance(0)
assertEqual(#asked_about, 1, "for when it is back")
for reason, change in pairs({
    ["a bulk download is running"] = function(target) target.bulk_running = true end,
    ["another page was opened"] = function(target) target.current_context = { kind = "books" } end,
    ["Home is being edited"] = function(target) target.board_edit = {} end,
    ["something covers Home"] = function(target) target.covered = true end,
    ["Home is the saved one"] = function(target) target.current_context.stale = true end,
    ["the catalog was closed"] = function(target) target.catalog_closed = true end,
    ["the books here are not known yet"] = function() maps_ready = false end,
    ["they arrived"] = function(target) target.on_device = { [70] = "a", [71] = "b" } end,
}) do
    catalog = waitingCatalog()
    catalog:askAboutWaiting()
    change(catalog)
    scheduler:advance(0)
    maps_ready = true
    assertEqual(#asked_about, 0, "nobody is asked when " .. reason)
end

-- A book asked for from a list came without its size: the server is asked for it
-- before the question.
local manifest_error
local function sizingCatalog(manifest)
    asked_about = {}
    local target = newCatalog()
    for _, book in ipairs({ { id = 70 }, { id = 71, sizeBytes = 300 }, { id = 72 } }) do target:offlineStore():addWaiting(book) end
    target.settings.catalog_delivery_profiles = { [target.client.server_url .. "|" .. target.client.username] = "original" }
    Capabilities.remember(target.client, { capabilities = { "catalogBulkManifest", "readAloudDeliveryVariants" } })
    function target.client.catalogManifest(_, query)
        table.insert(target.log, { name = "manifest", query.ids .. "/" .. query.size .. "/" .. tostring(query.variant) })
        if manifest_error then return nil, manifest_error end
        return manifest
    end
    return target
end
local function sizes()
    local out = {}
    for _, book in ipairs(asked_about[1] or {}) do table.insert(out, book.id .. ":" .. tostring(book.sizeBytes)) end
    return table.concat(out, ",")
end
catalog = sizingCatalog({ items = { { id = 70, files = { { sizeBytes = 100 } } } } })
catalog:askAboutWaiting()
scheduler:advance(0)
assertEqual(catalog.log[1][1], "70,72/2/original", "sizes are asked for in one request, for the books without one, as they would be downloaded")
assertEqual(catalog.fetches[1].invisible, true, "quietly")
assertEqual(sizes(), "70:100,71:300,72:nil", "and one that does not come keeps nobody waiting")
manifest_error = "timeout"
catalog = sizingCatalog()
catalog:askAboutWaiting()
scheduler:advance(0)
assertEqual(sizes(), "70:nil,71:300,72:nil", "nor does a request that fails")
manifest_error = nil
catalog = sizingCatalog({ items = {} })
Capabilities.remember(catalog.client, { capabilities = {} })
catalog:askAboutWaiting()
scheduler:advance(0)
assertEqual(#catalog.log .. "/" .. #asked_about, "0/1", "a server without the bulk manifest is not asked for it")
catalog = sizingCatalog({ items = {} })
function catalog:on_fetch() self.current_context = { kind = "books" } end
catalog:askAboutWaiting()
scheduler:advance(0)
assertEqual(#asked_about .. tostring(catalog.waiting_asked), "0nil", "Home left meanwhile leaves the question for the next time")

catalog = waitingCatalog()
catalog.on_device[70] = "/path/to/library/arrived.epub"
catalog:downloadWaiting()
local source = catalog.log[1][1]
assertEqual(catalog.log[1].name .. ids(source.ids) .. tostring(source.waiting), "bulkStart71true", "the ones still missing are downloaded as one run")
catalog = waitingCatalog()
catalog:offlineStore():addWaiting({ id = 72 })
catalog:waitingDownloaded({ ids = { 70, 71 } }, { { id = 71 } })
assertEqual(ids(catalog:waitingBooks()), "71,72", "after the run the one that failed waits on, and so does one asked for meanwhile")
catalog:waitingDownloaded({ ids = { 71 } }, nil)
assertEqual(ids(catalog:waitingBooks()), "72", "a run without failures settles them all")
catalog = waitingCatalog()
catalog:waitingDownloaded({ ids = { 70, 71 } }, {}, { { id = 70 } })
assertEqual(ids(catalog:waitingBooks()), "70", "one that failed before a run was stopped and picked up again waits on too")

-- ---------------------------------------------------------- the quiet fill

local FULL = { "catalogDeviceBooks", "readAloudDeliveryVariants" }

-- A server with `count` books, all of them on this device.
local function fillCatalog(count, opts)
    opts = opts or {}
    maps_ready, connected = true, true
    opts.capabilities = opts.capabilities or FULL
    opts.here = {}
    for id = 1, count do opts.here[id] = "/path/to/library/" .. id .. ".epub" end
    local target = newCatalog(opts)
    target.missing, target.page_error = {}, {}
    local function items(wanted)
        local out = {}
        for _, id in ipairs(wanted) do
            if not target.missing[id] then
                table.insert(out, described(id, "Book " .. id, { updatedAt = "v1", hasCover = opts.covers ~= false }))
            end
        end
        return out
    end
    function target.client.catalogDeviceBooks(_, wanted)
        table.insert(target.log, { name = "describe", #wanted <= 10 and ids(wanted) or #wanted })
        return { items = items(wanted), shelves = { libraries = { { id = 1, name = "Fiction" } } } }
    end
    function target.client.catalogBooks(_, query)
        table.insert(target.log, { name = "list", query.size <= 10 and query.ids or query.size })
        local wanted = {}
        for id in query.ids:gmatch("%d+") do table.insert(wanted, tonumber(id)) end
        return { items = items(wanted) }
    end
    function target.client.catalogBook(_, id, variant)
        table.insert(target.log, { name = "page", id .. ":" .. tostring(variant) })
        if target.page_error[id] then return nil, target.page_error[id] end
        return { id = id, title = "Book " .. id, updatedAt = "v1" }
    end
    return target
end
local function steps(target)
    local out = {}
    for _, step in ipairs(target.log) do table.insert(out, step.name .. " " .. tostring(step[1])) end
    target.log = {}
    return table.concat(out, "; ")
end
local function runFill(target)
    target:scheduleOfflineFill()
    scheduler:drain()
    return steps(target)
end

catalog = fillCatalog(4)
catalog:scheduleOfflineFill()
scheduler:advance(4)
assertEqual(#catalog.fetches, 0, "the reader's own first pages are let through")
scheduler:advance(1)
assertEqual(steps(catalog), "describe 1,2,3,4", "first the server describes the books here")
assertEqual(catalog:offlineStore():books()[2].entry.title, "Book 2", "which is kept at once")
assertEqual(catalog:offlineStore():meta("shelves").libraries[1].name, "Fiction", "with the shelves")
scheduler:advance(1)
assertEqual(steps(catalog), "page 1:audioless_epub; page 2:audioless_epub; page 3:audioless_epub; page 4:audioless_epub", "then their pages, as this device gets its files")
scheduler:advance(1)
assertEqual(steps(catalog), "", "a step at a time")
scheduler:advance(1)
assertEqual(steps(catalog), "covers 1,2,3", "then their covers")
scheduler:drain()
assertEqual(steps(catalog), "covers 4", "to the last")
assertEqual(catalog.offline_fill, nil, "and it is done")
for _, fetch in ipairs(catalog.fetches) do assertEqual(tostring(fetch.message) .. tostring(fetch.invisible), "niltrue", "none of it shows on screen") end
assertEqual(catalog.connections, 0, "or asks for a connection")
assertEqual(runFill(catalog), "", "the same books are not asked about again while the catalog is open")
catalog.on_device[5] = "/path/to/library/5.epub"
assertEqual(runFill(catalog), "describe 5; page 5:audioless_epub; covers 5", "one that arrived is")

-- The next time only pages that changed are fetched, and covers that are missing.
local again = fillCatalog(3)
again.client.username = catalog.client.username
again:offlineStore():putDetails({ { id = 2, title = "Old page", updatedAt = "v0" } }, "audioless_epub")
again.covers_here = { [1] = "a", [2] = "b", [3] = "c" }
assertEqual(runFill(again), "describe 1,2,3; page 2:audioless_epub", "what is kept and has not changed is not fetched again")

-- Books that left, on either side.
again = fillCatalog(2)
again.client.username = catalog.client.username
again.missing[2] = true
runFill(again)
local kept = {}
for id in pairs(again:offlineStore():books()) do table.insert(kept, id) end
assertEqual(ids(kept), "1", "a book not here any more is dropped, and so is one the server has no more")
assertEqual(again:cachedBookDetail(2), nil, "with its page")
assertEqual(again:cachedBookDetail(3) ~= nil, true, "a page of one that only left this device stays")

catalog = fillCatalog(450, { covers = false })
catalog:scheduleOfflineFill()
scheduler:advance(8)
assertEqual(steps(catalog):match("^(describe 200; describe 200; describe 50);") ~= nil, true, "a large device is described in parts")
scheduler:drain()
assertEqual(#catalog.log, 445, "and its pages follow five at a time, up to the last")

-- An older server lists the books by id instead, with less about each.
catalog = fillCatalog(3, { capabilities = { "readAloudDeliveryVariants" } })
catalog.client.catalogDeviceBooks = nil
assertEqual(runFill(catalog):sub(1, 11), "list 1,2,3;", "a server that cannot describe books lists them")
local entry = catalog:offlineStore():books()[1].entry
assertEqual(entry.titleKey .. #entry.seriesEntries .. #entry.collectionIds, OfflineLibrary.sortKey("Book 1") .. "00", "and the rest is worked out here")
assertEqual(catalog:offlineHasDates(), false, "without what only the newer one sends")
catalog = fillCatalog(250, { capabilities = {}, covers = false })
catalog:scheduleOfflineFill()
scheduler:advance(8)
assertEqual(steps(catalog):match("^list 100; list 100; list 50") ~= nil, true, "in smaller parts")

-- It gives way to whatever the reader is doing.
for reason, busy in pairs({
    ["a page is loading"] = function(target, on) target.connected_jobs = on and 1 or 0 end,
    ["a bulk download runs"] = function(target, on) target.bulk_running = on end,
    ["the page's covers are coming"] = function(target, on) target.thumbnail_worker_running = on end,
    ["a sync is due"] = function(target, on) target._manager.pending = on and 1 or 0 end,
    ["a sync runs"] = function(target, on) target._manager.running = on and {} or nil end,
    ["a book is downloading"] = function(target, on) target.current_context.downloading = on and {} or nil end,
}) do
    catalog = fillCatalog(1)
    busy(catalog, true)
    catalog:scheduleOfflineFill()
    scheduler:advance(60)
    assertEqual(steps(catalog), "", "nothing is fetched while " .. reason)
    busy(catalog, false)
    scheduler:advance(3)
    assertEqual(steps(catalog):sub(1, 10), "describe 1", "and it goes on after " .. reason)
end

-- And stops where it is when it cannot go on.
catalog = fillCatalog(1)
connected = false
catalog:scheduleOfflineFill()
assertEqual(catalog.offline_fill, nil, "it does not start offline")
connected = true
catalog:scheduleOfflineFill()
scheduler:advance(5)
connected = false
scheduler:drain()
assertEqual(steps(catalog) .. tostring(catalog.offline_fill), "describe 1nil", "and stops when the connection goes")
connected = true
catalog = fillCatalog(1)
catalog:scheduleOfflineFill()
catalog.catalog_closed = true
scheduler:drain()
assertEqual(steps(catalog), "", "or the catalog is closed")
catalog = fillCatalog(1)
catalog.fetch_error = "timeout"
assertEqual(runFill(catalog) .. #catalog.fetches .. tostring(catalog.offline_fill), "1nil", "or the server does not answer")
assertEqual(catalog:isOffline(), false, "which says nothing to the reader")
catalog.fetch_error = nil
assertEqual(runFill(catalog):sub(1, 10), "describe 1", "the books it could not ask about are asked about later")
catalog = fillCatalog(1)
catalog.listEnsureCapabilities = function() Capabilities.reset() end
assertEqual(runFill(catalog), "", "or what the server can do is not known")
catalog = fillCatalog(1)
FakeStore.new("https://books.example.com|" .. catalog.client.username).fails = true
assertEqual(runFill(catalog), "describe 1", "or nothing can be written")
catalog = fillCatalog(1)
maps_ready = false
catalog:scheduleOfflineFill()
scheduler:advance(20)
assertEqual(steps(catalog), "", "while the books here are being looked up it waits")
maps_ready = true
scheduler:advance(1)
assertEqual(steps(catalog), "describe 1", "and starts once they are known")

catalog = fillCatalog(7, { covers = false })
catalog.page_error = { [2] = 404 }
runFill(catalog)
assertEqual(tostring(catalog:cachedBookDetail(2)) .. catalog:cachedBookDetail(3).title .. catalog:cachedBookDetail(7).title, "nilBook 3Book 7", "a page the server refuses is passed over")
catalog = fillCatalog(7, { covers = false })
catalog.page_error = { [2] = "timeout" }
assertEqual(runFill(catalog), "describe 1,2,3,4,5,6,7; page 1:audioless_epub; page 2:audioless_epub", "one that did not get through ends it")

catalog.page_error = {}
assertEqual(runFill(catalog):sub(1, 45), "describe 1,2,3,4,5,6,7; page 1:audioless_epub", "and the next fill takes it up again")
assertEqual(runFill(catalog), "", "which then is done")
catalog = fillCatalog(12)
catalog.cover_result = false
assertEqual(select(2, runFill(catalog):gsub("covers", "")), 3, "three batches without a cover say the server gives out none")
assertEqual(runFill(catalog), "", "until the catalog is opened again")
catalog = fillCatalog(12)
catalog.cover_result = "interrupted"
assertEqual(select(2, runFill(catalog):gsub("covers", "")), 1, "an interrupted batch ends it at once")
catalog.cover_result = nil
assertEqual(select(2, runFill(catalog):gsub("covers", "")), 4, "and the covers come with the next fill")

-- A book that arrives while it runs is not forgotten.
catalog = fillCatalog(1)
catalog:scheduleOfflineFill()
scheduler:advance(5)
catalog.on_device[2] = "/path/to/library/2.epub"
catalog:scheduleOfflineFill()
scheduler:drain()
assertEqual(steps(catalog), "describe 1; page 1:audioless_epub; covers 1; describe 2; page 2:audioless_epub; covers 2", "its turn comes after the others")

-- What was set without a connection goes out when there is one.
catalog = newCatalog()
catalog:sendOfflineChanges()
assertEqual(#catalog._manager.drains, 1, "changes are sent")
connected = false
catalog:sendOfflineChanges()
assertEqual(#catalog._manager.drains, 1, "not without a connection")
connected = true
catalog._manager = nil
catalog:sendOfflineChanges()

-- Once they have arrived, what the server said before is out of date.
catalog = fillCatalog(1)
runFill(catalog)
catalog:offlineChangesSent()
assertEqual(did(catalog), "markStackDirty,loadDashboardRoot", "the pages underneath are loaded again when shown, and Home at once")
assertEqual(catalog.log[2][2].invisible, true, "behind what it shows")
catalog.log = {}
scheduler:drain()
assertEqual(steps(catalog):sub(1, 10), "describe 1", "and the books are asked about again")
catalog = fillCatalog(1, { context = { kind = "detail" } })
catalog:offlineChangesSent()
assertEqual(did(catalog) .. tostring(catalog.log[2][1].invisible), "markStackDirty,refreshCurrenttrue", "a book's page as well, in case the server had a later change")
catalog = fillCatalog(1, { context = { kind = "books" } })
catalog:offlineChangesSent()
assertEqual(did(catalog), "markStackDirty", "a list on screen has the changes already")
catalog = fillCatalog(1)
catalog.catalog_closed = true
catalog:offlineChangesSent()
assertEqual(did(catalog), "", "and a closed catalog is left alone")

-- ------------------------------------------------------ another account

catalog = fillCatalog(2)
catalog:waitForBook({ id = 80 })
catalog:noteUnreachable("timeout")
catalog.server_unreachable_at = nil
runFill(catalog)
catalog:offlineBooks()
catalog:askAboutWaiting()
scheduler:advance(0)
local first_account = catalog.client.username
catalog:noteUnreachable("timeout")
catalog.client.username = "someone else"
catalog:resetOffline()
assertEqual(catalog:isOffline(), false, "another server is not out of reach because the last one was")
assertEqual(next(catalog:offlineStore():books()), nil, "the new account finds none of the old one's books")
assertEqual(#catalog:waitingBooks(), 0, "nor the ones that were waiting")
assertEqual(catalog:cachedBookDetail(1), nil, "nor their pages")
catalog.on_device = {}
assertEqual(#catalog:offlineBooks(), 0, "nor a list of them")
catalog:offlineStore():addWaiting({ id = 81 })
catalog.offline_waiting = nil
assertEqual(ids(catalog:booksToAskAbout()), "81", "and is asked about its own")
assertEqual(FakeStore.new("https://books.example.com|" .. first_account):books()[1].entry.title, "Book 1", "what was the other's is still theirs")

-- A fill under way when it happens writes nothing any more, to either.
catalog = fillCatalog(2)
local previous = FakeStore.new("https://books.example.com|" .. catalog.client.username)
catalog.on_fetch = function(self)
    self.on_fetch = nil
    self.client.username = "yet another"
    self:resetOffline()
end
assertEqual(runFill(catalog), "describe 1,2", "a fill the account changed under ends")
assertEqual(tostring(next(previous:books())) .. tostring(next(catalog:offlineStore():books())), "nilnil", "without keeping what it brought")
assertEqual(catalog.offline_fill, nil, "for good")

print("bookorbit_catalog_offline_test.lua: ok")
