-- KOReader's `lua-ljsqlite3/init` over the system's SQLite, for specs that need
-- a real file: open, set_busy_timeout, exec, rowexec, prepare, bind, reset, step
-- and close, as bookorbit_offline_store calls them. What the binding does that a
-- caller can trip over is kept: integers are read back as int64 cdata, numbers
-- are bound as doubles, exec splits its text at every semicolon, and a failed
-- call raises SQLite's own message.

local ffi = require("ffi")

ffi.cdef[[
typedef struct sqlite3 sqlite3;
typedef struct sqlite3_stmt sqlite3_stmt;
int sqlite3_open_v2(const char *filename, sqlite3 **db, int flags, const char *vfs);
int sqlite3_close(sqlite3 *db);
const char *sqlite3_errmsg(sqlite3 *db);
int sqlite3_busy_timeout(sqlite3 *db, int ms);
int sqlite3_prepare_v2(sqlite3 *db, const char *sql, int bytes, sqlite3_stmt **stmt, const char **tail);
int sqlite3_step(sqlite3_stmt *stmt);
int sqlite3_reset(sqlite3_stmt *stmt);
int sqlite3_clear_bindings(sqlite3_stmt *stmt);
int sqlite3_finalize(sqlite3_stmt *stmt);
int sqlite3_bind_double(sqlite3_stmt *stmt, int index, double value);
int sqlite3_bind_null(sqlite3_stmt *stmt, int index);
int sqlite3_bind_text(sqlite3_stmt *stmt, int index, const char *value, int bytes, void (*destructor)(void *));
int sqlite3_column_count(sqlite3_stmt *stmt);
int sqlite3_column_type(sqlite3_stmt *stmt, int column);
int64_t sqlite3_column_int64(sqlite3_stmt *stmt, int column);
double sqlite3_column_double(sqlite3_stmt *stmt, int column);
const char *sqlite3_column_text(sqlite3_stmt *stmt, int column);
int sqlite3_column_bytes(sqlite3_stmt *stmt, int column);
]]

local OK, ROW, DONE = 0, 100, 101
local OPEN_READWRITE_CREATE = 0x2 + 0x4
local INTEGER, FLOAT, NULL = 1, 2, 5

local function load()
    -- Ubuntu's runtime package has only the versioned name.
    for _, name in ipairs({ "sqlite3", "libsqlite3.so.0", "libsqlite3.dylib" }) do
        local ok, library = pcall(ffi.load, name)
        if ok then return library end
    end
end

local function binding(lib)
    local TRANSIENT = ffi.cast("void (*)(void *)", -1)
    local open_connections = { count = 0 }

    local function check(db, code)
        if code ~= OK then error("ljsqlite3[" .. code .. "] " .. ffi.string(lib.sqlite3_errmsg(db)), 0) end
    end

    local Statement = {}
    Statement.__index = Statement

    function Statement:bind(...)
        for index = 1, select("#", ...) do
            local value = select(index, ...)
            local kind = type(value)
            if kind == "number" then check(self.db, lib.sqlite3_bind_double(self.handle, index, value))
            elseif kind == "string" then check(self.db, lib.sqlite3_bind_text(self.handle, index, value, #value, TRANSIENT))
            elseif value == nil then check(self.db, lib.sqlite3_bind_null(self.handle, index))
            else error("cannot bind a " .. kind) end
        end
        return self
    end

    function Statement:reset()
        lib.sqlite3_reset(self.handle)
        lib.sqlite3_clear_bindings(self.handle)
        return self
    end

    function Statement:step()
        local code = lib.sqlite3_step(self.handle)
        if code == DONE then return nil end
        if code ~= ROW then check(self.db, code) end
        local row = {}
        for column = 0, lib.sqlite3_column_count(self.handle) - 1 do
            local kind = lib.sqlite3_column_type(self.handle, column)
            if kind == INTEGER then row[column + 1] = lib.sqlite3_column_int64(self.handle, column)
            elseif kind == FLOAT then row[column + 1] = lib.sqlite3_column_double(self.handle, column)
            elseif kind ~= NULL then
                row[column + 1] = ffi.string(lib.sqlite3_column_text(self.handle, column), lib.sqlite3_column_bytes(self.handle, column))
            end
        end
        return row
    end

    function Statement:close()
        if self.closed then return end
        self.closed = true
        self.connection.statements[self] = nil
        lib.sqlite3_finalize(self.handle)
    end

    local Connection = {}
    Connection.__index = Connection

    function Connection:set_busy_timeout(ms)
        check(self.db, lib.sqlite3_busy_timeout(self.db, ms))
    end

    function Connection:prepare(sql)
        local out = ffi.new("sqlite3_stmt *[1]")
        check(self.db, lib.sqlite3_prepare_v2(self.db, sql, #sql, out, nil))
        local statement = setmetatable({ handle = out[0], db = self.db, connection = self }, Statement)
        self.statements[statement] = true
        return statement
    end

    function Connection:exec(sql)
        for command in sql:gmatch("[^;]+") do
            if command:match("%S") then
                local statement = self:prepare(command)
                while statement:step() do end
                statement:close()
            end
        end
    end

    function Connection:rowexec(sql)
        local statement = self:prepare(sql)
        local row = statement:step()
        statement:close()
        if row then return unpack(row) end
    end

    function Connection:close()
        if self.closed then return end
        self.closed = true
        open_connections.count = open_connections.count - 1
        for statement in pairs(self.statements) do statement:close() end
        lib.sqlite3_close(self.db)
    end

    return {
        open = function(path)
            local out = ffi.new("sqlite3 *[1]")
            local code = lib.sqlite3_open_v2(path, out, OPEN_READWRITE_CREATE, nil)
            if code ~= OK then
                local message = ffi.string(lib.sqlite3_errmsg(out[0]))
                lib.sqlite3_close(out[0])
                error("ljsqlite3[" .. code .. "] " .. message, 0)
            end
            open_connections.count = open_connections.count + 1
            return setmetatable({ db = out[0], statements = {} }, Connection)
        end,
    }, open_connections
end

-- Installs the binding and returns it with a table whose `count` is how many
-- connections are open now; nil where the system has no SQLite.
return function()
    local lib = load()
    if not lib then return nil end
    local SQ3, open_connections = binding(lib)
    package.loaded["lua-ljsqlite3/init"] = SQ3
    return SQ3, open_connections
end
