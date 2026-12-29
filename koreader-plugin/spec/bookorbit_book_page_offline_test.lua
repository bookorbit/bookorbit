-- A book's page and its changes without a connection: opened from what this
-- device knows, rated and marked in KOReader's own record of the book, and asked
-- for when it is not here.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;koreader-plugin/spec/?.lua;" .. package.path

local connected = true
local toasts = {}
package.loaded["gettext"] = setmetatable({}, { __call = function(_, text) return text end })
package.loaded["ffi/util"] = {
    template = function(pattern, ...)
        local args = { ... }
        return (pattern:gsub("%%(%d)", function(i) return tostring(args[tonumber(i)]) end))
    end,
}
package.loaded["document/documentregistry"] = { hasProvider = function(_, name) return name:match("%.epub$") ~= nil end }
package.loaded["util"] = {
    trim = function(text) return text:match("^%s*(.-)%s*$") end,
    fixUtf8 = function(text) return text end,
    htmlToPlainTextIfHtml = function(text) return text end,
}
package.loaded["ui/uimanager"] = { scheduleIn = function() end }
package.loaded["ui/geometry"] = {}
package.loaded["ui/network/manager"] = { isConnected = function() return connected end }
package.loaded["datetime"] = { secondsToHour = function() return "12:00" end }
package.loaded["bookorbit_board_data"] = { forecast = function() end, records = function() end }
package.loaded["bookorbit_stats_reader"] = {}
package.loaded["bookorbit_detail_view"] = {}
package.loaded["libs/libkoreader-lfs"] = { attributes = function() return nil end }
package.loaded["bookorbit_toast"] = {
    show = function(text) table.insert(toasts, text) end,
    error = function(text) table.insert(toasts, "error: " .. text) end,
}
package.loaded["bookorbit_sidecar"] = { sidecarMtime = function() return nil end }
package.loaded["bookorbit_state_manager"] = { hasOnDeviceMaps = function() return true end, lastExchange = function() return nil end }
require("bookorbit_catalog_util")
require("bookorbit_offline_library")
G_reader_settings = { isTrue = function() return false end }

local CatalogDetail = require("bookorbit_catalog_detail")
local DetailData = require("bookorbit_detail_data")
local FakeStore = require("helpers/fake_offline_store")
local installOffline = require("helpers/offline_catalog")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

local DUNE = "/path/to/library/dune.epub"

local function newCatalog(opts)
    opts = opts or {}
    connected = opts.offline ~= true
    toasts = {}
    FakeStore.removeAll()
    local catalog = {
        settings = {},
        stack = {},
        current_context = { kind = "books", books = opts.books },
        on_device = opts.here or {},
        client = { server_url = "https://books.example.com", username = "reader", sent = {} },
        saved = {},
        redraws = 0,
        connections = 0,
        messages = {},
        _manager = {},
    }
    function catalog._manager.saveBookState(_, path, state)
        table.insert(catalog.saved, { path = path, state = state })
    end
    function catalog.client:catalogSetReadStatus(id, status)
        table.insert(self.sent, id .. " " .. status)
        if opts.fails then return nil, opts.fails end
        return { readStatus = status }
    end
    function catalog.client:catalogSetRating(id, rating)
        table.insert(self.sent, id .. " " .. tostring(rating))
        if opts.fails then return nil, opts.fails end
        return { rating = rating }
    end
    for name, fn in pairs(CatalogDetail) do
        if type(fn) == "function" and name ~= "install" then catalog[name] = fn end
    end
    installOffline(catalog)
    function catalog:runConnected(fn)
        self.connections = self.connections + 1
        fn()
    end
    function catalog:fetch(message, fn)
        table.insert(self.messages, message)
        return fn()
    end
    function catalog:fetchDeliveryBook(id)
        table.insert(self.client.sent, "open " .. id)
        if opts.fails then return nil, opts.fails end
        return { id = id, title = "From the server", files = {} }
    end
    function catalog:showRetry(err, retry) self.retry = { err = err, run = retry } end
    function catalog:showWriteError(err) self.write_error = err end
    function catalog:persistSetting(key, value) self.settings[key] = value end
    function catalog:refreshOnDevice() return true end
    function catalog:onDeviceBookPath(book) return self.on_device[book.id] end
    function catalog:isOnDevice(book) return self.on_device[book.id] ~= nil end
    function catalog:onDeviceFilePath(file) return file.here end
    function catalog:thumbnailDisplay() return nil, "missing" end
    function catalog:detailListPosition() return nil end
    function catalog:bookMode() return self.current_context.kind == "books" end
    function catalog:detailMode() return self.current_context.kind == "detail" end
    function catalog:dashboardMode() return false end
    function catalog:markStackDirty() self.stack_dirty = true end
    function catalog:updateItems() self.redraws = self.redraws + 1 end
    function catalog.dashboardBooks() return {} end
    return catalog
end

-- ---------------------------------------------------------- opening a book

local function openBook(catalog, id, opts)
    local shown
    catalog:withBookDetail(id, opts or {}, function(detail, stale) shown = { title = detail.title, stale = stale } end)
    return shown
end

local catalog = newCatalog()
local shown = openBook(catalog, 1)
assertEqual(shown.title .. tostring(shown.stale), "From the serverfalse", "online the server's page is shown")
assertEqual(catalog:cachedBookDetail(1).title, "From the server", "and kept")
connected = false
shown = openBook(catalog, 1)
assertEqual(shown.title .. tostring(shown.stale), "From the servertrue", "without a connection the kept one is, marked as such")
assertEqual(catalog.connections, 1, "and no connection is asked for")
assertEqual(openBook(catalog, 2), nil, "a book nothing here knows does not open")
assertEqual(table.concat(toasts, "|"), "Connect to open this book", "and the reader is told what it takes")

catalog = newCatalog({ offline = true, books = { { id = 3, title = "In the list", formats = { "epub" } } } })
assertEqual(openBook(catalog, 3).title, "In the list", "one from a list opens with what the list said")

catalog = newCatalog({ fails = "timeout", books = { { id = 3, title = "In the list" } } })
shown = openBook(catalog, 3)
assertEqual(shown.title .. tostring(shown.stale), "In the listtrue", "a server that drops out while asked leaves this device to answer")
assertEqual(tostring(catalog.retry) .. #toasts, "nil0", "without a message")
openBook(catalog, 3)
assertEqual(#catalog.client.sent, 1, "and the next book does not wait for it again")
catalog = newCatalog({ fails = 404, books = { { id = 3, title = "In the list" } } })
assertEqual(openBook(catalog, 3), nil, "a server that refuses is not covered up")
assertEqual(catalog.retry.err, 404, "its answer is shown")
catalog.retry.run()
assertEqual(#catalog.client.sent, 2, "with a retry that asks again")
catalog = newCatalog({ fails = "cancelled", books = { { id = 3, title = "In the list" } } })
assertEqual(tostring(openBook(catalog, 3)) .. tostring(catalog.retry), "nilnil", "one the reader cancelled does nothing")
catalog = newCatalog()
local before = catalog:offlineStore()
function catalog:fetchDeliveryBook(id)
    self.client = { server_url = "https://books.example.com", username = "someone else", sent = {} }
    self:resetOffline()
    return { id = id, title = "Of the account before", files = {} }
end
assertEqual(openBook(catalog, 4), nil, "nor does one whose account was changed while it loaded")
assertEqual(tostring(before:detail(4, "audioless_epub")) .. tostring(catalog:cachedBookDetail(4)), "nilnil", "whose page is kept for neither")

-- ---------------------------------------------------- rating and marking it

local function bookPage(id)
    return { id = id, title = "Dune", readStatus = "unread", rating = 2, files = {}, formats = { "epub" } }
end

catalog = newCatalog({ here = { [1] = DUNE } })
local detail = bookPage(1)
catalog:applyReadStatus(detail, "reading")
assertEqual(catalog.client.sent[1] .. #catalog.saved, "1 reading0", "online the server is told, not KOReader's record")
assertEqual(detail.readStatus .. toasts[1], "readingMarked Reading", "and the page says so")
assertEqual(tostring(catalog.stack_dirty), "true", "the lists underneath are drawn again")
catalog:applyRating(detail, 5)
assertEqual(detail.rating .. toasts[2], "5Rating saved", "a rating too")
catalog:applyRating(detail, nil)
assertEqual(tostring(detail.rating) .. toasts[3] .. "/" .. catalog.client.sent[3], "nilRating cleared/1 nil", "or none")
assertEqual(table.concat(catalog.messages, "|"), "Saving the read status…|Saving your rating…|Saving your rating…", "with what is happening on screen")

assertEqual(catalog:offlineStore():books()[1].entry.readStatus, "reading", "and what the server took is what this device shows offline")
connected = false
assertEqual(openBook(catalog, 1).title, "Dune", "where the book opens")
connected = true

local KEPT = "Saved. It syncs when you're online"
catalog = newCatalog({ offline = true, here = { [1] = DUNE }, books = { { id = 1, readStatus = "unread" } } })
detail = bookPage(1)
catalog:applyReadStatus(detail, "read")
assertEqual(#catalog.client.sent .. "/" .. catalog.connections, "0/0", "offline the server is not asked, nor a connection")
assertEqual(catalog.saved[1].path .. catalog.saved[1].state.status, DUNE .. "complete", "KOReader's record of the book takes it")
assertEqual(detail.readStatus .. toasts[1], "read" .. KEPT, "and the reader knows it is on its way")
assertEqual(catalog.current_context.books[1].readStatus .. tostring(catalog.redraws > 0), "readtrue", "the list shows it at once")
catalog:applyRating(detail, 4)
catalog:applyRating(detail, nil)
assertEqual(catalog.saved[2].state.rating .. tostring(catalog.saved[3].state.rating_known) .. tostring(catalog.saved[3].state.rating), "4truenil", "stars are given and taken away the same way")
assertEqual(tostring(detail.rating) .. #toasts, "nil3", "each with its message")

local CONNECT = "Connect to change this book"
catalog:applyReadStatus(detail, "want_to_read")
assertEqual(detail.readStatus .. toasts[4], "read" .. CONNECT, "a status KOReader has no word for needs the server")
catalog = newCatalog({ offline = true })
detail = bookPage(1)
catalog:applyRating(detail, 4)
assertEqual(detail.rating .. toasts[1], "2" .. CONNECT, "so does a book that is not here")
assertEqual(catalog.redraws, 0, "and the page stays as it was")

-- The server drops out while it is told.
catalog = newCatalog({ here = { [1] = DUNE }, fails = "timeout" })
detail = bookPage(1)
catalog:applyReadStatus(detail, "on_hold")
assertEqual(#catalog.client.sent .. catalog.saved[1].state.status .. toasts[1], "1abandoned" .. KEPT, "what it did not take is kept here")
assertEqual(detail.readStatus .. tostring(catalog.write_error), "on_holdnil", "as if there had been no connection")
catalog:applyRating(detail, 3)
assertEqual(#catalog.client.sent .. "/" .. #catalog.saved, "1/2", "and it is not tried again for the next one")
catalog = newCatalog({ fails = "timeout" })
detail = bookPage(1)
catalog:applyRating(detail, 3)
assertEqual(catalog.write_error .. detail.rating .. #toasts, "timeout20", "a book that is not here says that it failed")
catalog = newCatalog({ here = { [1] = DUNE }, fails = 403 })
catalog:applyRating(detail, 3)
assertEqual(catalog.write_error .. #catalog.saved, "4030", "a refusal is shown, not kept for a sync that would be refused as well")
catalog = newCatalog({ here = { [1] = DUNE }, fails = "cancelled" })
catalog:applyRating(detail, 3)
assertEqual(tostring(catalog.write_error) .. #catalog.saved .. #toasts, "nil00", "a cancelled one is dropped")

-- -------------------------------------------------- what the page offers

local function model(target, page_detail, context)
    context = context or {}
    context.detail = page_detail
    return DetailData.build(target, context)
end
local function lockedStatuses(d)
    local out = {}
    for _, id in ipairs(DetailData.STATUSES) do
        if d.status_locked[id] then table.insert(out, id) end
    end
    return table.concat(out, ",")
end
local with_file = { id = 1, title = "Dune", files = { { format = "epub", role = "primary", sizeBytes = 1000 } } }
catalog = newCatalog({ here = { [1] = DUNE } })
local d = model(catalog, with_file)
assertEqual(tostring(d.offline) .. tostring(d.verdict_locked) .. lockedStatuses(d), "falsefalse", "online every verdict can be given")
d = model(catalog, with_file, { stale = true })
assertEqual(tostring(d.offline) .. d.primary.kind, "truestart", "a page the server did not send is an offline one, and the book opens")
connected = false
d = model(catalog, with_file)
assertEqual(tostring(d.offline) .. tostring(d.verdict_locked), "truefalse", "offline a book that is here can still be judged")
assertEqual(lockedStatuses(d), "want_to_read,abandoned,unread", "as far as KOReader has words for it")
catalog = newCatalog({ offline = true })
d = model(catalog, with_file)
assertEqual(tostring(d.verdict_locked) .. d.primary.kind, "truelater", "one that is not here can only be asked for")

-- Its button asks for the book, and takes that back.
catalog:detailPrimary(d, with_file)
assertEqual(tostring(catalog:isWaiting(1)) .. catalog.redraws, "true1", "a tap leaves it waiting")
assertEqual(catalog:waitingBooks()[1].sizeBytes, 1000, "with the size of its file")
d = model(catalog, with_file)
assertEqual(d.primary.kind, "queued", "which the button then says")
catalog:detailPrimary(d, with_file)
assertEqual(tostring(catalog:isWaiting(1)) .. catalog.redraws, "false2", "another tap takes it back")
assertEqual(model(catalog, with_file).primary.kind, "later", "to where it was")
catalog:detailPrimary({ primary = { kind = "later" } }, with_file, true)
assertEqual(catalog:isWaiting(1), false, "a tap on the cover asks for nothing")
assertEqual(model(catalog, { id = 2, title = "From a list" }).primary.kind, "later", "a book whose files nobody listed can be asked for as well")
assertEqual(model(catalog, { id = 2, title = "Heard", files = { { format = "m4b", role = "primary" } }, formats = { "m4b" } }).primary.kind, "none",
    "but not one there is nothing to read of")
connected = true
assertEqual(model(catalog, with_file).primary.kind, "download", "with a connection the button downloads")

print("bookorbit_book_page_offline_test.lua: ok")
