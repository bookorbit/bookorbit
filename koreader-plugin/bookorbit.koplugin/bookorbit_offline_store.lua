--[[--
What this device keeps of the library for when there is no connection: the
books on it, the book pages opened lately, and the books waiting to be
downloaded.

One small SQLite file per account in KOReader's settings folder, so one
reader's books are never shown to the next, and a change writes only its own
rows. Every value is a copy of something the server sent, which makes losing
the file harmless: a damaged one is deleted and filled again.

Each call opens the file, does its work and closes it. Nothing holds a
connection, so a request's child process never inherits one.
]]

local DataStorage = require("datastorage")
local lfs = require("libs/libkoreader-lfs")
local logger = require("logger")
local rapidjson = require("rapidjson")

local OfflineStore = {}
OfflineStore.__index = OfflineStore

local SCHEMA_VERSION = 1
local BUSY_TIMEOUT_MS = 2000
local ENCODE_OPTIONS = { empty_table_as_array = true }

-- Pages of books that are not on this device, newest kept.
OfflineStore.MAX_OTHER_DETAILS = 80

local SCHEMA = [[
DROP TABLE IF EXISTS book;
DROP TABLE IF EXISTS detail;
DROP TABLE IF EXISTS waiting;
DROP TABLE IF EXISTS meta;
CREATE TABLE book (id INTEGER PRIMARY KEY, entry TEXT NOT NULL, fetched_at INTEGER NOT NULL);
CREATE TABLE detail (id INTEGER NOT NULL, delivery TEXT NOT NULL, detail TEXT NOT NULL,
    version TEXT NOT NULL, saved_at INTEGER NOT NULL, PRIMARY KEY (id, delivery));
CREATE TABLE waiting (id INTEGER PRIMARY KEY, entry TEXT NOT NULL, queued_at INTEGER NOT NULL);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
]]

local function folder()
    return DataStorage:getSettingsDir()
end

-- account: a string naming the server and the user.
function OfflineStore.new(account)
    local md5 = require("ffi/sha2").md5
    return setmetatable({ path = folder() .. "/bookorbit_offline_" .. md5(tostring(account)) .. ".sqlite3" }, OfflineStore)
end

local function removeFile(path)
    for _i, suffix in ipairs({ "", "-journal", "-wal", "-shm" }) do os.remove(path .. suffix) end
end

-- Forgets every account's books: signing out leaves nothing of them behind.
function OfflineStore.removeAll()
    local ok, iter, state = pcall(lfs.dir, folder())
    if not ok then return end
    local found = {}
    for name in iter, state do
        if name:match("^bookorbit_offline_%x+%.sqlite3$") then table.insert(found, folder() .. "/" .. name) end
    end
    for _i, path in ipairs(found) do removeFile(path) end
end

function OfflineStore:exists()
    return lfs.attributes(self.path, "mode") == "file"
end

local function encode(value)
    local text, err = rapidjson.encode(value, ENCODE_OPTIONS)
    if not text then error("encode: " .. tostring(err), 0) end
    return text
end

local function decode(text)
    local ok, value = pcall(rapidjson.decode, text)
    return ok and type(value) == "table" and value or nil
end

-- Runs fn(conn) inside one transaction and returns what it returns, or nil when
-- the file could not be read or written. `reading` skips a file that does not
-- exist rather than creating an empty one.
function OfflineStore:run(fn, reading)
    if reading and not self:exists() then return nil end
    local conn
    local ok, result = pcall(function()
        conn = require("lua-ljsqlite3/init").open(self.path)
        conn:set_busy_timeout(BUSY_TIMEOUT_MS)
        if tonumber(conn:rowexec("PRAGMA user_version;")) ~= SCHEMA_VERSION then
            conn:exec("BEGIN;" .. SCHEMA .. "PRAGMA user_version = " .. SCHEMA_VERSION .. "; COMMIT;")
        end
        conn:exec(reading and "BEGIN;" or "BEGIN IMMEDIATE;")
        local value = fn(conn)
        conn:exec("COMMIT;")
        return value
    end)
    if conn then pcall(conn.close, conn) end
    if ok then return result end
    logger.warn("BookOrbit: offline store failed", result)
    local message = tostring(result)
    if message:find("malformed", 1, true) or message:find("not a database", 1, true) then removeFile(self.path) end
    return nil
end

local function each(conn, sql, params, visit)
    local stmt = conn:prepare(sql)
    local ok, err = pcall(function()
        stmt:bind(unpack(params))
        local row = stmt:step()
        while row do
            visit(row)
            row = stmt:step()
        end
    end)
    stmt:close()
    if not ok then error(err, 0) end
end

local function writer(conn, sql)
    local stmt = conn:prepare(sql)
    return function(...) stmt:reset():bind(...):step() end, function() stmt:close() end
end

-- ---------------------------------------------------- books on this device

-- { [id] = { entry, fetched_at } } for every book kept.
function OfflineStore:books()
    return self:run(function(conn)
        local out = {}
        each(conn, "SELECT id, entry, fetched_at FROM book;", {}, function(row)
            local entry = decode(row[2])
            if entry then out[tonumber(row[1])] = { entry = entry, fetched_at = tonumber(row[3]) } end
        end)
        return out
    end, true) or {}
end

-- Keeps `entries` and drops the books in `gone` with their pages: the server
-- was asked for those and no longer has them for this reader.
function OfflineStore:putBooks(entries, gone, now)
    return self:run(function(conn)
        local put, put_done = writer(conn, "INSERT OR REPLACE INTO book (id, entry, fetched_at) VALUES (?, ?, ?);")
        for _i, entry in ipairs(entries or {}) do put(entry.id, encode(entry), now or os.time()) end
        put_done()
        local drop, drop_done = writer(conn, "DELETE FROM book WHERE id = ?;")
        local drop_detail, drop_detail_done = writer(conn, "DELETE FROM detail WHERE id = ?;")
        for _i, id in ipairs(gone or {}) do
            drop(id)
            drop_detail(id)
        end
        drop_done()
        drop_detail_done()
        return true
    end) == true
end

-- Forgets the books that are no longer on this device. Their pages stay, among
-- the newest others.
function OfflineStore:keepBooks(on_device)
    return self:run(function(conn)
        local stale = {}
        each(conn, "SELECT id FROM book;", {}, function(row)
            local id = tonumber(row[1])
            if not on_device[id] then table.insert(stale, id) end
        end)
        local drop, done = writer(conn, "DELETE FROM book WHERE id = ?;")
        for _i, id in ipairs(stale) do drop(id) end
        done()
        return #stale
    end, true) or 0
end

-- ------------------------------------------------------------- book pages

-- The kept page of one book as the server sent it for this kind of delivery.
function OfflineStore:detail(id, delivery)
    return self:run(function(conn)
        local found
        each(conn, "SELECT detail FROM detail WHERE id = ? AND delivery = ?;", { id, delivery }, function(row) found = decode(row[1]) end)
        return found
    end, true)
end

-- { [id] = version } of every page kept for a delivery, to see which ones the
-- server has changed since.
function OfflineStore:detailVersions(delivery)
    return self:run(function(conn)
        local out = {}
        each(conn, "SELECT id, version FROM detail WHERE delivery = ?;", { delivery }, function(row) out[tonumber(row[1])] = row[2] end)
        return out
    end, true) or {}
end

-- saved_at orders the pages of books that are not on this device.
function OfflineStore:putDetails(details, delivery, now)
    return self:run(function(conn)
        local put, done = writer(conn, "INSERT OR REPLACE INTO detail (id, delivery, detail, version, saved_at) VALUES (?, ?, ?, ?, ?);")
        for _i, detail in ipairs(details) do
            put(detail.id, delivery, encode(detail), tostring(detail.updatedAt or ""), now or os.time())
        end
        done()
        conn:exec([[
            DELETE FROM detail WHERE id NOT IN (SELECT id FROM book) AND rowid NOT IN (
                SELECT rowid FROM detail WHERE id NOT IN (SELECT id FROM book)
                ORDER BY saved_at DESC, rowid DESC LIMIT ]] .. OfflineStore.MAX_OTHER_DETAILS .. ");")
        return true
    end) == true
end

-- --------------------------------------------------------- waiting books

-- The books asked for without a connection, in the order they were.
function OfflineStore:waiting()
    return self:run(function(conn)
        local out = {}
        each(conn, "SELECT entry FROM waiting ORDER BY queued_at, id;", {}, function(row)
            local entry = decode(row[1])
            if entry then table.insert(out, entry) end
        end)
        return out
    end, true) or {}
end

function OfflineStore:addWaiting(entry, now)
    return self:run(function(conn)
        local put, done = writer(conn, "INSERT OR REPLACE INTO waiting (id, entry, queued_at) VALUES (?, ?, ?);")
        put(entry.id, encode(entry), now or os.time())
        done()
        return true
    end) == true
end

function OfflineStore:removeWaiting(ids)
    return self:run(function(conn)
        local drop, done = writer(conn, "DELETE FROM waiting WHERE id = ?;")
        for _i, id in ipairs(ids) do drop(id) end
        done()
        return true
    end, true) == true
end

-- ------------------------------------------------------------------ meta

function OfflineStore:meta(key)
    return self:run(function(conn)
        local found
        each(conn, "SELECT value FROM meta WHERE key = ?;", { key }, function(row) found = decode(row[1]) end)
        return found
    end, true)
end

function OfflineStore:setMeta(key, value)
    return self:run(function(conn)
        local put, done = writer(conn, "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?);")
        put(key, encode(value))
        done()
        return true
    end) == true
end

return OfflineStore
