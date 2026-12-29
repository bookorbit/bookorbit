--[[--
The catalog without a connection.

Browsing never asks for Wi-Fi: with none, every list, a book's page and the
shelves are answered from what this device kept (bookorbit_offline_store) by
the rules the server follows (bookorbit_offline_library). Only the Offline
button connects.

While the catalog is open and a connection is there anyway, the store is filled
quietly: the books on this device, then their pages and covers, a few at a time.
Nothing is downloaded for books that are not here, and no book file ever is.

A book can be asked for without a connection; it waits here until the next one.
A rating or a status set on a book that is here goes into KOReader's own record
of it, and from there out with the next sync.
]]

local NetworkMgr = require("ui/network/manager")
local Trapper = require("ui/trapper")
local UIManager = require("ui/uimanager")
local logger = require("logger")
local _ = require("bookorbit_gettext")

local BookOrbitStateManager = require("bookorbit_state_manager")
local Capabilities = require("bookorbit_capabilities")
local CatalogLists = require("bookorbit_catalog_lists")
local CatalogUtil = require("bookorbit_catalog_util")
local Delivery = require("bookorbit_delivery")
local OfflineLibrary = require("bookorbit_offline_library")
local OfflineStore = require("bookorbit_offline_store")

local cloneParams = CatalogUtil.cloneParams

local CatalogOffline = {}

CatalogOffline.DEVICE_BOOKS_CAPABILITY = "catalogDeviceBooks"

-- A server that did not answer is not asked again on every tap for this long.
local UNREACHABLE_SECONDS = 60
-- KOReader announces a connection up to two seconds after what waited for it ran.
local ANNOUNCED_SECONDS = 5
local FILL_START_DELAY = 5
local FILL_STEP_DELAY = 1
local FILL_BUSY_DELAY = 3
local FILL_BOOK_BATCH = 200
local FILL_LIST_BATCH = 100
local FILL_DETAIL_BATCH = 5
local SIZES_LIMIT = 100

-- KOReader's word for each status it can hold, and the other way round.
local LOCAL_STATUS = { reading = "reading", rereading = "reading", on_hold = "abandoned", abandoned = "abandoned", read = "complete", skimmed = "complete" }
local SERVER_STATUS = { reading = "reading", abandoned = "on_hold", complete = "read" }
local SETTABLE = { reading = "reading", on_hold = "abandoned", read = "complete" }

-- ------------------------------------------------------------- the connection

function CatalogOffline:isOffline()
    if not NetworkMgr:isConnected() then return true end
    local since = self.server_unreachable_at
    return since ~= nil and os.time() - since < UNREACHABLE_SECONDS
end

-- Failures that are not about reaching the server: it answered, or was not asked.
local ANSWERED = { cancelled = true, body_too_large = true, response_too_large = true, incomplete_series = true }

-- Whether a failed request means the server is out of reach. A status code means
-- it answered, which the device's own books must not hide; one that a proxy
-- answers with when it cannot get through to BookOrbit does not.
function CatalogOffline.outOfReach(err)
    if type(err) == "number" then return err >= 502 and err <= 504 or err >= 520 and err <= 530 end
    return not ANSWERED[err] and not Delivery.errorText(err)
end

function CatalogOffline:noteUnreachable(err)
    if not self.outOfReach(err) then return false end
    logger.warn("BookOrbit: server unreachable, showing the books on this device", err)
    self.server_unreachable_at = os.time()
    return true
end

-- opts.connect: the reader asked for the server. Picking a shelf for Home
-- (dashboard_source_index) takes the whole library too.
local function needsServer(opts)
    return opts ~= nil and (opts.connect == true or opts.dashboard_source_index ~= nil)
end

-- Asks the server, for which a connection is asked for only when the page cannot
-- do without; else this device answers while there is none.
function CatalogOffline:askOrAnswer(ask, answer, opts)
    if needsServer(opts) then
        self.server_unreachable_at = nil
        return self:runConnected(function()
            self.connect_asked_at = os.time()
            ask()
        end)
    elseif self:isOffline() then
        return answer()
    end
    self:runConnected(ask)
end

-- After a failed request: this device's answer when the server is out of reach.
-- The reader is told instead when the server refused, or could not be reached
-- for something that needs it.
function CatalogOffline:requestFailed(err, opts, answer, retry)
    if err == "cancelled" then return end
    if self:noteUnreachable(err) and not needsServer(opts) then return answer() end
    self:showRetry(err, retry)
end

-- What the page shows was not answered by the server.
function CatalogOffline:showsOffline(context)
    context = context or self.current_context or {}
    return self:isOffline() or context.answered_here == true
end

-- Whether the server can now be asked for a page that was shown without it.
function CatalogOffline:canAskAgain(context)
    return (context.answered_here or context.stale) and not self:isOffline()
end

-- Loads the page on screen from the server. opts.connect: the reader asked for
-- it; without, nobody did.
function CatalogOffline:askAgain(opts)
    opts = opts or { invisible = true }
    local kind = (self.current_context or {}).kind
    if kind == "dashboard" then return self:loadDashboardRoot(true, opts) end
    if kind == "detail" then return self:refreshCurrent(opts) end
    return self:listReload({ page = 1, connect = opts.connect })
end

-- The Offline button: the one place in the catalog that asks for a connection
-- to browse with. What is on screen is loaded again from the server.
function CatalogOffline:connectNow()
    self.server_unreachable_at = nil
    return self:askAgain({ connect = true })
end

-- KOReader broadcasts these to every open widget.
function CatalogOffline:onNetworkConnected()
    self.server_unreachable_at = nil
    UIManager:scheduleIn(0.5, function()
        if self.catalog_closed or self.connected_jobs > 0 or not NetworkMgr:isConnected() then return end
        -- The Offline button has just loaded this page itself.
        if self.connect_asked_at and os.time() - self.connect_asked_at <= ANNOUNCED_SECONDS then return end
        local context = self.current_context or {}
        local busy = context.list_sheet or self:isBulkSelectionActive()
        if context.kind == "dashboard" or self:canAskAgain(context) and not busy then
            self:askAgain()
        else
            self:updateItems(nil, true)
        end
    end)
    self:sendOfflineChanges()
    self:scheduleOfflineFill()
end

function CatalogOffline:onNetworkDisconnected()
    if self.catalog_closed or not self.current_context then return end
    self:updateItems(nil, true)
end

-- ------------------------------------------------------------------ the store

function CatalogOffline:offlineStore()
    if not self.offline_store then
        self.offline_store = OfflineStore.new(Delivery.key(self.client))
        self:adoptLegacyDetails()
    end
    return self.offline_store
end

-- Book pages used to be kept in KOReader's main settings file, which is written
-- whole on every change.
function CatalogOffline:adoptLegacyDetails()
    local legacy = self.settings.catalog_detail_cache
    if legacy == nil then return end
    if type(legacy) == "table" then
        local prefix = Delivery.key(self.client) .. "|"
        local by_delivery = {}
        for key, cached in pairs(legacy) do
            local delivery = type(key) == "string" and key:sub(1, #prefix) == prefix and key:sub(#prefix + 1):match("^([^|]+)|")
            if delivery and type(cached) == "table" and type(cached.detail) == "table" and cached.detail.id then
                by_delivery[delivery] = by_delivery[delivery] or {}
                table.insert(by_delivery[delivery], cached.detail)
            end
        end
        for delivery, details in pairs(by_delivery) do
            if not self.offline_store:putDetails(details, delivery) then return end
        end
    end
    self:persistSetting("catalog_detail_cache", nil)
end

-- After an account change nothing of the previous one may be read or written.
function CatalogOffline:resetOffline()
    self.offline_store = nil
    self.offline_entries = nil
    self.local_records = nil
    self.offline_waiting = nil
    self.offline_asked = nil
    self.waiting_asked = nil
    self.server_unreachable_at = nil
    self:stopOfflineFill()
end

local function deliveryKey(self)
    return Delivery.preference(self.settings, self.client)
end

-- ------------------------------------------------------- the books that are here

local function fileProps(path)
    local ok, props = pcall(function()
        local DocSettings = require("docsettings")
        if not DocSettings:hasSidecarFile(path) then return nil end
        return DocSettings:open(path):readSetting("doc_props")
    end)
    return ok and props or nil
end

-- A list item or a book page as the entry the store holds, for a server that
-- cannot say more about a book.
local function entryFrom(item)
    local entry = {}
    for _i, key in ipairs({ "id", "title", "authors", "seriesId", "seriesName", "seriesIndex", "progressPercentage", "lastReadAt",
        "readStatus", "formats", "hasCover", "addedAt", "updatedAt", "coverVersion", "libraryId", "rating", "publishedDate", "publishedYear", "isbn13", "isbn10" }) do
        entry[key] = item[key]
    end
    entry.authors = entry.authors or {}
    entry.formats = entry.formats or {}
    entry.titleKey = OfflineLibrary.sortKey(item.title)
    entry.authorEntries = {}
    for _i, name in ipairs(entry.authors) do table.insert(entry.authorEntries, { name = name, sortKey = OfflineLibrary.authorKey(name) }) end
    entry.authorKey = entry.authorEntries[1] and entry.authorEntries[1].sortKey
    entry.seriesEntries = {}
    if item.seriesId and item.seriesName then
        table.insert(entry.seriesEntries, { id = item.seriesId, name = item.seriesName, sortKey = OfflineLibrary.sortKey(item.seriesName),
            seriesIndex = item.seriesIndex, position = tonumber(item.seriesIndex), bookCount = item.seriesMembers and #item.seriesMembers or nil })
    end
    entry.collectionIds = {}
    for _i, collection in ipairs(item.collections or {}) do table.insert(entry.collectionIds, collection.id) end
    entry.smartScopeIds = {}
    return entry
end

local function isoTime(at)
    return os.date("!%Y-%m-%dT%H:%M:%S.000Z", at)
end

-- KOReader's own record of a book, read again only once its file has changed.
local function localRecord(self, path, mtime)
    self.local_records = self.local_records or {}
    local kept = self.local_records[path]
    if not kept or kept.mtime ~= mtime then
        local known, read = pcall(require("bookorbit_sidecar").extract, path)
        read = known and read or nil
        kept = { mtime = mtime, known = read ~= nil }
        if read then kept.percent, kept.status, kept.rating = tonumber(read.percent_finished), read.status, read.rating end
        self.local_records[path] = kept
    end
    return kept.known and kept or nil
end

-- A book with what was read, rated or marked on this device, from KOReader's own
-- record of it: all of that when the record is newer than what the server said at
-- fetched_at, else only what has not been sent, which the server cannot know. The
-- record of a book that is open is behind what was set by hand since (an edit).
local function overlayLocal(self, entry, path, fetched_at, opened_at)
    local Sidecar = require("bookorbit_sidecar")
    local mtime = Sidecar.sidecarMtime(path)
    if not mtime then return entry end
    local newer = mtime >= fetched_at
    local sent = BookOrbitStateManager.lastExchange(path) or { sidecarMtime = mtime }
    local status_edit, rating_edit = sent.statusEdit, sent.ratingEdit
    if not newer and sent.sidecarMtime == mtime and not status_edit and not rating_edit then return entry end
    local read = localRecord(self, path, mtime)
    if not read then return entry end
    local status, rating = read.status, read.rating
    if status_edit and status_edit.at >= mtime then status = status_edit.value end
    if rating_edit and rating_edit.at >= mtime then rating = rating_edit.value end
    local out = {}
    for key, value in pairs(entry) do out[key] = value end
    local last_read = CatalogUtil.isoToEpoch(entry.lastReadAt) or 0
    local unsent = not Sidecar.positionSent(read.percent, sent.progressPushedPct) and mtime > last_read
    if (newer or unsent) and read.percent then out.progressPercentage = math.min(100, read.percent * 100) end
    if (newer or unsent) and opened_at and opened_at > last_read and (unsent or opened_at > fetched_at) then out.lastReadAt = isoTime(opened_at) end
    local marked_here = newer or status_edit
        or status ~= sent.statusSynced and mtime > (CatalogUtil.isoToEpoch(entry.statusUpdatedAt) or 0)
    if marked_here and status and LOCAL_STATUS[entry.readStatus] ~= status then out.readStatus = SERVER_STATUS[status] end
    -- KOReader keeps whole stars. No stars there are either ones taken away on
    -- this device or ones it has never been told of.
    if newer or rating_edit or rating ~= sent.ratingSynced then
        if rating then
            if math.floor(tonumber(entry.rating) or 0) ~= rating then out.rating = rating end
        elseif rating_edit or sent.ratingSynced ~= nil then
            out.rating = nil
        end
    end
    return out
end

local function openedTimes()
    local out = {}
    local ok, history = pcall(require, "readhistory")
    for _i, item in ipairs(ok and type(history) == "table" and history.hist or {}) do
        if item.file and item.time then out[item.file] = item.time end
    end
    return out
end

-- A book as a page saved at saved_at (this device's time) shows it, with what this
-- device did to it afterwards.
function CatalogOffline:withDeviceProgress(book, saved_at)
    local path = self:onDeviceBookPath(book)
    if not path then return book end
    return overlayLocal(self, book, path, saved_at, openedTimes()[path])
end

-- Books the server just sent, with the status and the rating the reader set here
-- that it has not been told of yet.
function CatalogOffline:withUnsentChanges(books)
    for _i, book in ipairs(books or {}) do
        local path = self:onDeviceBookPath(book)
        local sent = path and BookOrbitStateManager.lastExchange(path) or {}
        if sent.statusEdit then book.readStatus = SERVER_STATUS[sent.statusEdit.value] or book.readStatus end
        if sent.ratingEdit then book.rating = sent.ratingEdit.value end
    end
end

-- The books of a Home saved at saved_at that are being read: what was read on this
-- device afterwards comes first, and what was finished on it is left out. While
-- the device's books are still being found this is the saved list; the board is
-- drawn again once they are.
function CatalogOffline:deviceContinueReading(saved, saved_at)
    local opened, by_id = openedTimes(), nil
    local since_then, out, known = {}, {}, {}
    for _i, book in ipairs(saved or {}) do
        local path = self:onDeviceBookPath(book)
        book = self:withDeviceProgress(book, saved_at)
        known[book.id] = true
        if OfflineLibrary.bucketOf(book) ~= "finished" then
            local at = path and opened[path] or 0
            if at > saved_at then table.insert(since_then, { at = at, book = book }) else table.insert(out, book) end
        end
    end
    for id, path in pairs(self.on_device or {}) do
        local at = opened[path] or 0
        if not known[id] and at > saved_at then
            by_id = by_id or select(2, self:offlineBooks())
            if by_id[id] and OfflineLibrary.bucketOf(by_id[id]) == "reading" then table.insert(since_then, { at = at, book = by_id[id] }) end
        end
    end
    table.sort(since_then, function(a, b)
        if a.at ~= b.at then return a.at > b.at end
        return a.book.id < b.book.id
    end)
    for i, item in ipairs(since_then) do table.insert(out, i, item.book) end
    return out
end

-- Every book on this device as an entry, with this device's own progress. Kept
-- until the books here or what is known of them change.
function CatalogOffline:offlineBooks()
    if not BookOrbitStateManager.hasOnDeviceMaps() then pcall(BookOrbitStateManager.onDeviceMaps) end
    self:refreshOnDevice()
    local kept = self.offline_entries
    if kept and kept.generation == self.on_device_generation then return kept.list, kept.by_id end
    local store = self:offlineStore()
    local stored = store:books()
    local opened = openedTimes()
    local list, by_id = {}, {}
    for id in pairs(self.on_device or {}) do
        local path = self:onDeviceBookPath({ id = id })
        if path then
            local known = stored[id]
            local entry
            if known then
                entry = overlayLocal(self, known.entry, path, known.fetched_at, opened[path])
            else
                local detail = store:detail(id, deliveryKey(self))
                entry = overlayLocal(self, detail and entryFrom(detail) or OfflineLibrary.fileEntry(id, path, fileProps(path)), path, 0, opened[path])
            end
            by_id[id] = entry
            table.insert(list, entry)
        end
    end
    self.offline_entries = { list = list, by_id = by_id, generation = self.on_device_generation }
    return list, by_id
end

-- An offline list on screen was made from another set of files: one was deleted
-- outside the plugin since.
function CatalogOffline:offlineListOutOfDate()
    local context, kept = self.current_context or {}, self.offline_entries
    if not (kept and context.answered_here and self:isOffline()) or kept.generation == self.on_device_generation then return false end
    return not (self:dashboardMode() or self:detailMode() or context.list_sheet or self:isBulkSelectionActive())
end

function CatalogOffline:forgetOfflineBooks()
    self.offline_entries = nil
end

-- The names their covers are kept under, which the cover cache never drops.
function CatalogOffline:offlineCoverNames()
    local names = {}
    local function keep(book)
        local name = self:thumbnailName(book)
        if name then names[name] = true end
    end
    for _id, known in pairs(self:offlineStore():books()) do
        keep(known.entry)
        for _i, author in ipairs(known.entry.authorEntries or {}) do
            keep(self:listPhotoBook({ authorId = author.id, hasPhoto = author.hasPhoto }) or {})
        end
    end
    for _i, book in ipairs(self:waitingBooks()) do keep(book) end
    return names
end

-- ------------------------------------------------------------------ the lists

-- One screen of a book list, the request it answers, and how many books are here.
function CatalogOffline:offlineBookPage(params)
    local entries = self:offlineBooks()
    local query = cloneParams(params)
    query.excludeIds, query.size = nil, nil
    if not query.sort then
        local sort, order = self:listDefaultSort()
        query.sort, query.order = sort, query.order or order
    end
    query.order = self:effectiveOrder(query)
    local kind = self:listKind({ kind = "books", params = query })
    -- A series and an author are drawn whole and paged on this device.
    local whole = kind == "seriespage" or kind == "authorpage"
    local size = whole and math.max(1, #entries) or self:listCapacity(kind, self:listView(kind), query)
    return OfflineLibrary.books(entries, query, size), query, #entries
end

-- What a page answered by this device adds to its context. books: how many are
-- here in all, which tells an empty device from a filter that matches nothing.
local function answeredHere(books, extra)
    local context = { answered_here = true, device_books = books }
    for key, value in pairs(extra or {}) do context[key] = value end
    return context
end

function CatalogOffline:showOfflineBooks(params, title, push)
    local body, query, books = self:offlineBookPage(params)
    -- The device filters stay in the request for when the server is back, but
    -- say nothing here: every book is on this device.
    self:showBookPage(body, query, title, push ~= false, answeredHere(books, { on_device_filter = false, not_on_device_filter = false }))
end

function CatalogOffline:showOfflineSection(section, opts)
    local entries = self:offlineBooks()
    local size = self:listCapacity(section, self:listView(section), { sort = opts.sort })
    local build = section == "authors" and OfflineLibrary.authors or OfflineLibrary.series
    self:showSectionPage(section, build(entries, opts, size), opts, answeredHere(#entries))
end

function CatalogOffline:showOfflineShelves(opts)
    local entries = self:offlineBooks()
    local shelves = OfflineLibrary.shelves(entries, self:offlineStore():meta("shelves"))
    self:showShelvesPage(shelves, opts, answeredHere(#entries, { empty_shelves = shelves.empty }))
end

function CatalogOffline:showOfflineSearch(q, opts)
    local entries = self:offlineBooks()
    self:showSearchPage(q, OfflineLibrary.search(entries, q, CatalogLists.SEARCH_LIMITS), opts, answeredHere(#entries))
end

-- Whether the server has described the books here, publication dates included.
function CatalogOffline:offlineHasDates()
    return self:offlineStore():meta("shelves") ~= nil
end

-- The libraries the filter sheet offers.
function CatalogOffline:offlineLibraries()
    local names = self:offlineStore():meta("shelves")
    local out = {}
    for _i, library in ipairs(names and names.libraries or {}) do table.insert(out, { id = library.id, title = library.name }) end
    return out
end

-- ---------------------------------------------------------------- a book's page

function CatalogOffline:cachedBookDetail(book_id)
    return self:offlineStore():detail(book_id, deliveryKey(self))
end

-- What the server now says of a book, for the lists.
local function updateEntry(self, book, keys)
    local store = self:offlineStore()
    local known = store:books()[book.id]
    if not known and not self:isOnDevice(book) then return end
    local entry = known and known.entry or entryFrom(book)
    if entry.readStatus ~= book.readStatus then entry.statusUpdatedAt = isoTime(os.time()) end
    for _i, key in ipairs(keys) do entry[key] = book[key] end
    store:putBooks({ entry })
    self:forgetOfflineBooks()
end

-- Keeps a page the server just sent. The lists take its status and progress too.
function CatalogOffline:cacheBookDetail(detail)
    if type(detail) ~= "table" or detail.id == nil then return end
    self:offlineStore():putDetails({ detail }, deliveryKey(self))
    updateEntry(self, detail, { "title", "authors", "readStatus", "progressPercentage", "lastReadAt", "rating", "formats", "hasCover", "coverVersion" })
    self:withUnsentChanges({ detail })
end

-- Keeps a status or a rating the server has just taken.
function CatalogOffline:rememberChange(book)
    local changed = { "readStatus", "progressPercentage", "rating" }
    local detail = self:cachedBookDetail(book.id)
    if detail then
        for _i, key in ipairs(changed) do detail[key] = book[key] end
        self:offlineStore():putDetails({ detail }, deliveryKey(self))
    end
    updateEntry(self, book, changed)
end

-- A book as some page on screen or under it already shows it.
function CatalogOffline:knownBook(book_id)
    local function find(list)
        for _i, book in ipairs(list or {}) do
            if type(book) == "table" and book.id == book_id then return book end
        end
    end
    local contexts = { self.current_context or {} }
    for i = #(self.stack or {}), 1, -1 do table.insert(contexts, self.stack[i].context or {}) end
    for _i, context in ipairs(contexts) do
        local found = find(context.books) or find(context.list and context.list.books)
            or context.dashboard and find(self.dashboardBooks(context.dashboard))
            or context.detail and find(self:detailRelatedBooks(context.detail))
        if found then return found end
        for _j, entry in ipairs(context.entries or {}) do
            found = find(entry.previewBooks)
            if found then return found end
        end
    end
    return find(self:waitingBooks())
end

-- The file of a book that is on this device: its id and its format.
function CatalogOffline:fileHere(book)
    local path = self:onDeviceBookPath(book)
    if not path then return nil end
    for file_id, file_path in pairs(self.on_device_files or {}) do
        if file_path == path then return file_id, string.lower(path:match("%.([^./]+)$") or "") end
    end
end

-- The page of a book without the server: the one kept, else what a list says
-- about it. nil for a book nothing here knows.
function CatalogOffline:offlineDetail(book_id)
    local _list, here = self:offlineBooks()
    local entry = here[book_id]
    local detail = self:cachedBookDetail(book_id)
    local known = entry or not detail and self:knownBook(book_id)
    if not detail then
        if not known then return nil end
        detail = { partial = true }
        for key, value in pairs(known) do detail[key] = value end
        -- Only the formats are known, and of the files behind them the one here.
        detail.files = detail.files or {}
        if #detail.files == 0 then
            local file_id, file_format = self:fileHere(known)
            for _i, format in ipairs(known.formats or {}) do
                table.insert(detail.files, { id = string.lower(format) == file_format and file_id or nil, format = format, role = "primary" })
            end
        end
    elseif entry then
        for _i, key in ipairs({ "readStatus", "progressPercentage", "lastReadAt", "rating" }) do detail[key] = entry[key] end
    end
    return detail
end

-- ------------------------------------------------------- rating and status

-- Whether this status can be set without the server: KOReader has a word for it
-- and the book is here.
function CatalogOffline.offlineSettable(status)
    return SETTABLE[status] ~= nil
end

-- Writes a status or a rating into KOReader's record of a book on this device,
-- and leaves it for the next sync. change: { status } or { rating = n or false }.
function CatalogOffline:saveOffline(detail, change)
    local path = self:detailReadPath(detail) or self:onDeviceBookPath(detail)
    local plugin = self._manager
    if not path or not plugin or not plugin.saveBookState then return false end
    local state = {}
    if change.status then
        if not SETTABLE[change.status] then return false end
        state.status_known, state.status = true, SETTABLE[change.status]
    end
    if change.rating ~= nil then state.rating_known, state.rating = true, change.rating or nil end
    plugin:saveBookState(path, state)
    if self.local_records then self.local_records[path] = nil end
    if change.status then detail.readStatus = change.status end
    if change.rating ~= nil then detail.rating = change.rating or nil end
    self:forgetOfflineBooks()
    return true
end

-- ------------------------------------------------------------- waiting books

-- The books asked for without a connection that are still not here.
function CatalogOffline:waitingBooks()
    if not self.offline_waiting then self.offline_waiting = self:offlineStore():waiting() end
    local out, arrived = {}, {}
    for _i, book in ipairs(self.offline_waiting) do
        if self:isOnDevice(book) then table.insert(arrived, book.id) else table.insert(out, book) end
    end
    if #arrived > 0 then
        self:offlineStore():removeWaiting(arrived)
        self.offline_waiting = out
    end
    return out
end

function CatalogOffline:isWaiting(book_id)
    for _i, book in ipairs(self:waitingBooks()) do
        if book.id == book_id then return true end
    end
    return false
end

function CatalogOffline:waitForBook(detail)
    local file = self:nextDownloadFile(self:supportedFiles(detail))
    local entry = {
        id = detail.id, title = detail.title, authors = detail.authors, formats = detail.formats,
        hasCover = detail.hasCover, coverVersion = detail.coverVersion, updatedAt = detail.updatedAt,
        sizeBytes = file and self:fileDisplaySize(file) or nil,
    }
    local kept = self:offlineStore():addWaiting(entry)
    self.offline_waiting = nil
    self.waiting_asked = nil
    return kept
end

function CatalogOffline:stopWaitingFor(book_ids)
    self:offlineStore():removeWaiting(book_ids)
    self.offline_waiting = nil
end

-- The books Home asks about: once each time the catalog is opened, and only when
-- the server they come from has just answered.
function CatalogOffline:booksToAskAbout()
    if self.waiting_asked or self.bulk_running or self:isOffline() or (self.current_context or {}).stale then return nil end
    -- Until the books here are known, one that has arrived since looks missing.
    if not BookOrbitStateManager.hasOnDeviceMaps() then return nil end
    local books = self:waitingBooks()
    return #books > 0 and books or nil
end

function CatalogOffline:canAskAboutWaiting()
    return not self.catalog_closed and self:dashboardMode() and not self.board_edit and self:boardIsTopmost()
end

-- Asks for the sizes of the books that were asked for from a list, which does not
-- give them. The question is asked without the ones that do not come.
function CatalogOffline:sizeWaitingBooks(books)
    local ids = {}
    for _i, book in ipairs(books) do
        if not book.sizeBytes and #ids < SIZES_LIMIT then table.insert(ids, book.id) end
    end
    if #ids == 0 then return end
    local body = self:fetch(nil, function()
        if not Capabilities.supports(self.client, "catalogBulkManifest") then return nil, "unsupported_server" end
        local variant, err = Delivery.resolve(self.settings, self.client)
        if err then return nil, err end
        return self.client:catalogManifest({ ids = table.concat(ids, ","), size = #ids, variant = variant })
    end, { invisible = true })
    local sizes = {}
    for _i, item in ipairs(body and body.items or {}) do
        local file = self:bulkChooseFile(item)
        sizes[item.id] = file and self:fileDisplaySize(file) or nil
    end
    for _i, book in ipairs(books) do book.sizeBytes = book.sizeBytes or sizes[book.id] end
end

-- Books left for later stay waiting, and are asked about when the catalog is
-- next opened.
function CatalogOffline:askAboutWaiting()
    if self.asking_about_waiting or not self:booksToAskAbout() then return end
    self.asking_about_waiting = true
    -- After Home has been painted: the sheet is drawn over a copy of the screen.
    UIManager:tickAfterNext(function()
        Trapper:wrap(function()
            local books = self:canAskAboutWaiting() and self:booksToAskAbout()
            if books then self:sizeWaitingBooks(books) end
            self.asking_about_waiting = nil
            -- Home may have been left, or the books have arrived, since.
            books = books and self:canAskAboutWaiting() and self:booksToAskAbout()
            if not books then return end
            self.waiting_asked = true
            require("bookorbit_waiting_sheet").open(self, books)
        end)
    end)
end

function CatalogOffline:downloadWaiting()
    self:refreshOnDevice()
    local source = self:bulkBooksSource(self:waitingBooks(), _("Waiting books"))
    source.waiting = true
    self:bulkStart(source)
end

-- After a run over them only the ones that failed wait on: the rest are here,
-- or are nothing this reader or the server can give. failed_before: by a part of
-- the run that was stopped and has now been finished.
function CatalogOffline:waitingDownloaded(source, failed_books, failed_before)
    local failed = {}
    for _i, book in ipairs(failed_books or {}) do failed[book.id] = true end
    for _i, book in ipairs(failed_before or {}) do failed[book.id] = true end
    local settled = {}
    for _i, id in ipairs(source.ids) do
        if not failed[id] then table.insert(settled, id) end
    end
    self:stopWaitingFor(settled)
end

-- ------------------------------------------------------------- the quiet fill

function CatalogOffline:initOffline()
    self.connected_jobs = 0
    self.offline_fill_generation = 0
end

function CatalogOffline:stopOfflineFill()
    self.offline_fill_generation = (self.offline_fill_generation or 0) + 1
    self.offline_fill = nil
end

-- What was set here without a connection goes out, with or without automatic
-- sync: online it would have been sent at once.
function CatalogOffline:sendOfflineChanges()
    if self._manager and not self:isOffline() then self._manager:requestLifecycleOutboxDrain("network_connected") end
end

-- They have reached the server: what it said before is out of date, in the store
-- and on the pages under this one. Home counts them, and a book's page shows what
-- stands when the server had something later. A list on screen had them already.
function CatalogOffline:offlineChangesSent()
    if self.catalog_closed then return end
    self.offline_asked = nil
    self:scheduleOfflineFill()
    self:markStackDirty()
    if self:dashboardMode() or self:detailMode() then self:askAgain() end
end

-- Starts filling the store shortly: every book here once per opened catalog,
-- after that only books that arrived since.
function CatalogOffline:scheduleOfflineFill()
    if self.catalog_closed or self:isOffline() then return end
    if self.offline_fill then
        self.offline_fill.again = true
        return
    end
    self.offline_fill_generation = self.offline_fill_generation + 1
    self.offline_fill = { generation = self.offline_fill_generation, step = "books", asked = {} }
    self:nextFillStep(FILL_START_DELAY)
end

function CatalogOffline:nextFillStep(delay)
    local fill = self.offline_fill
    UIManager:scheduleIn(delay or FILL_STEP_DELAY, function()
        if not fill or self.offline_fill ~= fill or self.catalog_closed then return end
        if self:isOffline() then return self:stopOfflineFill() end
        -- What the reader is doing, and a sync that may carry newer progress, go first.
        local plugin = self._manager
        local sync = plugin and plugin.getSyncCoordinatorStatus and plugin:getSyncCoordinatorStatus() or {}
        if self.connected_jobs > 0 or self.bulk_running or self.thumbnail_worker_running or sync.current or (sync.pending_count or 0) > 0
                or (self.current_context or {}).downloading then
            return self:nextFillStep(FILL_BUSY_DELAY)
        end
        Trapper:wrap(function()
            local ok, more = pcall(self.runFillStep, self, fill)
            if self.offline_fill ~= fill then return end
            if not ok then logger.warn("BookOrbit: keeping this device's books failed", more) end
            if ok and more then return self:nextFillStep() end
            self.offline_fill = nil
            -- What a fill that broke off has left out is asked for by the next one.
            if fill.finished then
                self.offline_asked = self.offline_asked or {}
                for id in pairs(fill.asked) do self.offline_asked[id] = true end
            end
            if ok and fill.again then self:scheduleOfflineFill() end
        end)
    end)
end

local function stillFilling(self, fill)
    return self.offline_fill == fill and not self.catalog_closed
end

-- One step of the fill; true while there is more to do.
function CatalogOffline:runFillStep(fill)
    if fill.step == "books" then return self:fillBooks(fill) end
    if fill.step == "details" then return self:fillDetails(fill) end
    return self:fillCovers(fill)
end

local function take(list, from, limit)
    local out = {}
    for i = from, math.min(#list, from + limit - 1) do table.insert(out, list[i]) end
    return out
end

function CatalogOffline:fillBooks(fill)
    if not fill.ids then
        self:listEnsureCapabilities()
        if not stillFilling(self, fill) or not Capabilities.cached(self.client) then return false end
        if not self:refreshOnDevice() then return true end
        self:offlineStore():keepBooks(self.on_device)
        local asked = self.offline_asked or {}
        fill.ids, fill.at = {}, 1
        for id in pairs(self.on_device) do
            if not asked[id] then table.insert(fill.ids, id) end
        end
        table.sort(fill.ids)
        fill.entries = {}
        if #fill.ids == 0 then return false end
    end
    local known = Capabilities.cached(self.client) or {}
    local described = known[CatalogOffline.DEVICE_BOOKS_CAPABILITY] == true
    local ids = take(fill.ids, fill.at, described and FILL_BOOK_BATCH or FILL_LIST_BATCH)
    local store = self:offlineStore()
    local body = self:fetch(nil, function()
        if described then return self.client:catalogDeviceBooks(ids) end
        return self.client:catalogBooks({ ids = table.concat(ids, ","), sort = "title", page = 1, size = #ids })
    end, { invisible = true })
    if not stillFilling(self, fill) or type(body) ~= "table" or type(body.items) ~= "table" then return false end
    local entries, returned, gone = {}, {}, {}
    for _i, item in ipairs(body.items) do
        local entry = described and item or entryFrom(item)
        returned[item.id] = true
        table.insert(entries, entry)
        table.insert(fill.entries, entry)
    end
    for _i, id in ipairs(ids) do
        fill.asked[id] = true
        if not returned[id] then table.insert(gone, id) end
    end
    if not store:putBooks(entries, gone) then return false end
    if body.shelves then store:setMeta("shelves", body.shelves) end
    self:forgetOfflineBooks()
    fill.at = fill.at + #ids
    if fill.at > #fill.ids then
        fill.step, fill.at = "details", 1
        local versions = store:detailVersions(deliveryKey(self))
        fill.details = {}
        for _i, entry in ipairs(fill.entries) do
            if versions[entry.id] ~= tostring(entry.updatedAt or "") then table.insert(fill.details, entry.id) end
        end
    end
    return true
end

function CatalogOffline:fillDetails(fill)
    local ids = take(fill.details, fill.at, FILL_DETAIL_BATCH)
    if #ids == 0 then
        fill.step, fill.at = "covers", 1
        fill.covers = {}
        for _i, entry in ipairs(fill.entries) do
            if entry.hasCover and not self:cachedThumbnailPath(entry) then table.insert(fill.covers, entry) end
        end
        fill.finished = #fill.covers == 0
        return not fill.finished
    end
    local variant, err = self:fillVariant(fill)
    if err or not stillFilling(self, fill) then return false end
    local delivery = deliveryKey(self)
    local client = self.client
    local details = self:fetch(nil, function()
        local out = {}
        for _i, id in ipairs(ids) do
            local detail, detail_err = client:catalogBook(id, variant)
            if detail and detail.id then table.insert(out, detail)
            elseif type(detail_err) ~= "number" then return nil, detail_err end
        end
        return out
    end, { invisible = true })
    if not stillFilling(self, fill) or type(details) ~= "table" then return false end
    self:offlineStore():putDetails(details, delivery)
    fill.at = fill.at + #ids
    return true
end

-- The delivery every page of this fill is asked for in, settled once.
function CatalogOffline:fillVariant(fill)
    if not fill.variant_known then
        local body, err = self:fetch(nil, function()
            local variant, resolve_err = Delivery.resolve(self.settings, self.client)
            if resolve_err then return nil, resolve_err end
            return { variant = variant }
        end, { invisible = true })
        if not body then return nil, err or "unavailable" end
        fill.variant_known, fill.variant = true, body.variant
    end
    return fill.variant
end

function CatalogOffline:fillCovers(fill)
    local batch = take(fill.covers, fill.at, CatalogUtil.THUMBNAIL_BATCH_SIZE)
    if #batch == 0 then
        fill.finished = true
        return false
    end
    fill.at = fill.at + #batch
    local arrived = self:keepCovers(batch)
    if arrived == nil or not stillFilling(self, fill) then return false end
    -- A few covers can be missing on the server; one batch after another without
    -- any says the server is not giving out covers now.
    fill.without = arrived and 0 or (fill.without or 0) + 1
    fill.finished = fill.without >= 3
    return not fill.finished
end

function CatalogOffline.install(Catalog)
    for name, fn in pairs(CatalogOffline) do
        if name ~= "install" and type(fn) == "function" then Catalog[name] = fn end
    end
end

return CatalogOffline
