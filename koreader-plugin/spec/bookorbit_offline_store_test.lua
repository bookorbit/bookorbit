-- What this device keeps for browsing without a connection, in a real SQLite
-- file: one per account, readable after a restart, and never worth more than the
-- server's own copy, so a damaged one is thrown away.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;koreader-plugin/spec/?.lua;koreader-plugin/spec/helpers/?.lua;" .. package.path

local SQ3, connections = require("helpers/real_sqlite")()
if not SQ3 then
    print("bookorbit_offline_store_test.lua: skipped, no SQLite library on this system")
    os.exit(0)
end

local fs = require("helpers/temp_filesystem").new()
local json = require("helpers/tiny_json")
local warnings = 0
package.loaded["datastorage"] = { getSettingsDir = function() return fs.path end }
package.loaded["libs/libkoreader-lfs"] = {
    attributes = function(path, attribute) return fs:attributes(path, attribute) end,
    dir = function(path) return fs:list(path) end,
}
package.loaded["logger"] = { warn = function() warnings = warnings + 1 end }
package.loaded["rapidjson"] = json
package.loaded["ffi/sha2"] = {
    md5 = function(text) return (text:gsub(".", function(char) return string.format("%02x", char:byte()) end)) end,
}

local Store = require("bookorbit_offline_store")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        fs:cleanup()
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

local function idsOf(map)
    local ids = {}
    for id in pairs(map) do table.insert(ids, id) end
    table.sort(ids)
    return table.concat(ids, ",")
end

local function listed(entries)
    local ids = {}
    for _, entry in ipairs(entries) do table.insert(ids, entry.id) end
    return table.concat(ids, ",")
end

local function isFile(path) return fs:attributes(path, "mode") == "file" end

-- Run through a spec's own connection, to see or change what is really stored.
local function raw(store, sql)
    local conn = SQ3.open(store.path)
    local value = conn:rowexec(sql)
    conn:close()
    return value
end

local store = Store.new("https://books.example.com|reader")

-- ------------------------------------------------------- nothing kept yet

assertEqual(next(store:books()), nil, "a new account has no books")
assertEqual(store:detail(1, "original"), nil, "nor pages")
assertEqual(next(store:detailVersions("original")), nil, "nor versions of them")
assertEqual(#store:waiting(), 0, "nor waiting books")
assertEqual(store:meta("shelves"), nil, "nor shelves")
assertEqual(store:keepBooks({}), 0, "there is nothing to drop")
assertEqual(store:removeWaiting({ 1 }), false, "nor to stop waiting for")
assertEqual(isFile(store.path), false, "and asking does not create a file")
assertEqual(warnings, 0, "or warn about one that is missing")

-- --------------------------------------------------------------- the books

local dune = { id = 1, title = 'Dune "1"\n', authors = { "Frank Herbert" }, formats = {}, progressPercentage = 12.5, hasCover = true }
assertEqual(store:putBooks({ dune, { id = 2, title = "Émile" }, { id = 3000000, title = "Three" } }, nil, 1000), true, "books are kept")
local books = store:books()
assertEqual(idsOf(books), "1,2,3000000", "each under its plain number")
assertEqual(books[1].entry.title, dune.title, "with its text as it was")
assertEqual(books[1].entry.progressPercentage, 12.5, "and its numbers")
assertEqual(books[1].entry.authors[1], "Frank Herbert", "and its lists")
assertEqual(type(books[1].entry.formats), "table", "an empty list stays one")
assertEqual(books[1].entry.hasCover, true, "and its flags")
assertEqual(books[2].entry.title, "Émile", "accents survive")
assertEqual(type(books[1].fetched_at) .. books[1].fetched_at, "number1000", "when it was fetched is a plain number, to compare with a file's time")
assertEqual(tostring(raw(store, "SELECT entry LIKE '%\"formats\":[]%' FROM book WHERE id = 1;")), "1LL", "an empty list is written as a list")

store:putBooks({ { id = 1, title = "Dune, again" } }, nil, 2000)
books = store:books()
assertEqual(books[1].entry.title .. books[1].fetched_at, "Dune, again2000", "a newer copy replaces the one kept")
assertEqual(books[1].entry.authors, nil, "as a whole")
assertEqual(books[2].fetched_at, 1000, "the others are left alone")
assertEqual(Store.new("https://books.example.com|reader"):books()[1].entry.title, "Dune, again", "it is all there after a restart")

local before = os.time()
store:putBooks({ { id = 4, title = "Now" } })
assertEqual(store:books()[4].fetched_at >= before, true, "without a time given it is now")

-- A book the server no longer has for this reader goes with its pages.
store:putDetails({ { id = 1, updatedAt = "a" }, { id = 2, updatedAt = "b" } }, "original")
store:putDetails({ { id = 2, updatedAt = "c" } }, "audioless_epub")
assertEqual(store:putBooks({ { id = 5, title = "Five" } }, { 2, 4, 999 }), true, "books come and go in one write")
assertEqual(idsOf(store:books()), "1,5,3000000", "the ones that are gone are dropped")
assertEqual(store:detail(2, "original"), nil, "with their page")
assertEqual(store:detail(2, "audioless_epub"), nil, "in every delivery")
assertEqual(store:detail(1, "original").updatedAt, "a", "the pages of the others stay")
assertEqual(store:putBooks(), true, "nothing to write is no failure")

-- A book that left this device is only a book that is not here.
assertEqual(store:keepBooks({ [1] = "/path/to/library/dune.epub", [77] = "/path/to/library/other.epub" }), 2, "books not here any more are dropped")
assertEqual(idsOf(store:books()), "1", "and the ones that are stay")
assertEqual(store:keepBooks({ [1] = true }), 0, "a second pass finds nothing")
assertEqual(store:keepBooks({}), 1, "an empty device keeps none")
assertEqual(store:detail(1, "original").updatedAt, "a", "but the page that was read stays")

-- One write is all or nothing.
store:putBooks({ { id = 1, title = "Dune" } }, nil, 3000)
warnings = 0
assertEqual(store:putBooks({ { id = 6 }, { id = 7, broken = function() end } }, { 1 }), false, "a write that fails says so")
assertEqual(idsOf(store:books()), "1", "and leaves everything as it was")
assertEqual(warnings, 1, "with a warning in the log")

-- ----------------------------------------------------------- the book pages

store = Store.new("https://books.example.com|pages")
local function pages(from, to, extra)
    local out = {}
    for id = from, to do table.insert(out, { id = id, title = "Book " .. id, updatedAt = extra or "v1" }) end
    return out
end
store:putDetails({ { id = 1, title = "With audio", updatedAt = "v1" } }, "original")
store:putDetails({ { id = 1, title = "Text only", updatedAt = "v2" } }, "audioless_epub")
assertEqual(store:detail(1, "original").title .. "/" .. store:detail(1, "audioless_epub").title, "With audio/Text only", "a book has a page per delivery")
assertEqual(store:detail(1, "other"), nil, "and none for another")
assertEqual(store:detailVersions("original")[1] .. store:detailVersions("audioless_epub")[1], "v1v2", "each with its own version")
store:putDetails({ { id = 2 }, { id = 3, updatedAt = "v3" } }, "original")
assertEqual(idsOf(store:detailVersions("original")), "1,2,3", "versions are listed for one delivery, under plain numbers")
assertEqual(store:detailVersions("original")[2], "", "a page without a version has an empty one")
store:putDetails({ { id = 3, title = "Newer", updatedAt = "v4" } }, "original")
assertEqual(store:detail(3, "original").title .. store:detailVersions("original")[3], "Newerv4", "a newer page replaces the one kept")

-- Only pages of books that are not here are counted, and only the oldest go.
store = Store.new("https://books.example.com|many")
local MAX = Store.MAX_OTHER_DETAILS
assertEqual(MAX, 80, "the pages of eighty other books are kept")
local here = {}
for id = 1, 100 do table.insert(here, { id = id, title = "Here " .. id }) end
store:putBooks(here)
store:putDetails(pages(1, 100), "original", 10)
assertEqual(tonumber(raw(store, "SELECT count(*) FROM detail;")), 100, "every book here keeps its page")
store:putDetails(pages(1001, 1000 + MAX), "original", 20)
assertEqual(tonumber(raw(store, "SELECT count(*) FROM detail;")), 100 + MAX, "beside as many others as are allowed")
store:putDetails(pages(2001, 2001), "original", 30)
assertEqual(store:detail(1001, "original"), nil, "one more drops the oldest of those")
assertEqual(store:detail(1002, "original") ~= nil and store:detail(2001, "original") ~= nil, true, "and only that one")
store:putDetails(pages(1002, 1002, "again"), "original", 40)
store:putDetails(pages(2002, 2002), "original", 50)
assertEqual(store:detail(1002, "original") ~= nil, true, "a page that was opened again is not the oldest")
assertEqual(store:detail(1003, "original"), nil, "the one after it is")
store:putDetails(pages(1, 1), "audioless_epub", 1)
assertEqual(store:detail(1, "audioless_epub") ~= nil, true, "an old page of a book that is here is never the one to go")
assertEqual(tonumber(raw(store, "SELECT count(*) FROM detail;")), 101 + MAX, "the limit still holds for the others")
store:keepBooks({ [1] = true })
store:putDetails(pages(3001, 3001), "original", 60)
assertEqual(store:detail(1, "original") ~= nil, true, "after books left, the page of one that stayed is kept")
assertEqual(tonumber(raw(store, "SELECT count(*) FROM detail WHERE id <> 1;")), MAX, "and those that left count as others")
assertEqual(store:detail(50, "original"), nil, "being the oldest, they went first")

-- ------------------------------------------------------- the waiting books

store = Store.new("https://books.example.com|waiting")
assertEqual(store:addWaiting({ id = 30, title = "Third" }, 300), true, "a book is asked for")
store:addWaiting({ id = 20, title = "First" }, 100)
store:addWaiting({ id = 10, title = "Second" }, 200)
store:addWaiting({ id = 5, title = "Also second" }, 200)
assertEqual(listed(store:waiting()), "20,5,10,30", "they are listed in the order they were asked for")
assertEqual(store:waiting()[1].title, "First", "with what is known of each")
store:addWaiting({ id = 20, title = "First, again" }, 400)
assertEqual(listed(store:waiting()), "5,10,30,20", "asking again puts a book last, once")
assertEqual(store:removeWaiting({ 10, 20, 999 }), true, "books stop waiting")
assertEqual(listed(store:waiting()), "5,30", "and the others go on")
assertEqual(store:removeWaiting({}), true, "none to remove is no failure")

-- ------------------------------------------------------------ the rest

assertEqual(store:setMeta("shelves", { libraries = { { id = 1, name = "Fiction" } }, collections = {} }), true, "shelf names are kept")
store:setMeta("other", { 1 })
assertEqual(store:meta("shelves").libraries[1].name, "Fiction", "and read back")
assertEqual(#store:meta("shelves").collections, 0, "with the empty lists")
store:setMeta("shelves", { libraries = {} })
assertEqual(#store:meta("shelves").libraries, 0, "a newer value replaces the one kept")
assertEqual(store:meta("other")[1], 1, "under its own name")
assertEqual(store:meta("unknown"), nil, "one that was never set is nil")

-- -------------------------------------------- damage and older versions

warnings = 0
fs:write("this is no database, only text that is long enough to be read as a header of one", store.path)
fs:write("left over", store.path .. "-journal")
assertEqual(next(store:books()), nil, "a damaged file reads as empty")
assertEqual(isFile(store.path) or isFile(store.path .. "-journal"), false, "and is deleted with what belongs to it")
assertEqual(warnings, 1, "with a warning in the log")
assertEqual(store:putBooks({ { id = 8, title = "Filled again" } }), true, "so it can be filled again")
assertEqual(store:books()[8].entry.title, "Filled again", "from scratch")
fs:write("this is no database, only text that is long enough to be read as a header of one", store.path)
assertEqual(store:addWaiting({ id = 9 }), false, "a write to a damaged file fails once")
assertEqual(store:addWaiting({ id = 9 }), true, "and then works")

store:putBooks({ { id = 8, title = "Kept" }, { id = 9, title = "Unreadable" } })
raw(store, "UPDATE book SET entry = '{\"id\":9,' WHERE id = 9;")
assertEqual(idsOf(store:books()), "8", "a book whose text cannot be read is left out, not the others")

raw(store, "PRAGMA user_version = 99;")
assertEqual(next(store:books()), nil, "a file of another version starts empty")
assertEqual(tostring(raw(store, "PRAGMA user_version;")), "1LL", "in the current version")

-- Another process may be writing to the file.
store:putBooks({ { id = 8, title = "Kept" } })
local other = SQ3.open(store.path)
other:exec("BEGIN IMMEDIATE;")
assertEqual(store:books()[8].entry.title, "Kept", "reading does not wait for a writer")
other:exec("COMMIT;")
other:close()

-- ------------------------------------------------------------ the accounts

local first, second = Store.new("https://books.example.com|first"), Store.new("https://books.example.com|second")
assertEqual(first.path ~= second.path, true, "each account has a file of its own")
assertEqual(first.path:match("([^/]+)$"):match("^bookorbit_offline_%x+%.sqlite3$") ~= nil, true, "named without saying whose it is")
first:putBooks({ { id = 1, title = "Mine" } })
second:putBooks({ { id = 1, title = "Yours" } })
first:addWaiting({ id = 2 })
assertEqual(first:books()[1].entry.title .. "/" .. second:books()[1].entry.title, "Mine/Yours", "one reader's books are not the other's")
assertEqual(#second:waiting(), 0, "nor are the ones they asked for")

-- Signing out removes them all, and nothing that is not this plugin's.
local others = { "statistics.sqlite3", "bookorbit_offline_notes.sqlite3.bak", "bookorbit_offline_.sqlite3", "settings.reader.lua", "xbookorbit_offline_ab.sqlite3" }
for _, name in ipairs(others) do fs:write("keep", fs.path .. "/" .. name) end
fs:write("left over", first.path .. "-wal")
fs:write("left over", first.path .. "-shm")
Store.removeAll()
assertEqual(isFile(first.path) or isFile(second.path) or isFile(first.path .. "-wal") or isFile(first.path .. "-shm"), false, "every account's file goes")
for _, name in ipairs(others) do assertEqual(isFile(fs.path .. "/" .. name), true, name .. " is not touched") end
assertEqual(next(first:books()), nil, "an open catalog then finds nothing kept")
Store.removeAll()
package.loaded["libs/libkoreader-lfs"].dir = function() error("cannot open the folder") end
Store.removeAll()

assertEqual(connections.count, 0, "no call leaves a connection open for a child process to inherit")
fs:cleanup()
print("bookorbit_offline_store_test.lua: ok")
