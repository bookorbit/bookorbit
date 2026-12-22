--[[--
Extra request headers read from a plain text file on the device, so gateway
credentials (such as Cloudflare Access service tokens) can be copied onto the
reader without typing them into settings. One "Name: Value" per line; blank
lines and lines starting with # are ignored. File headers win over saved ones.
--]]

local BookOrbitApi = require("bookorbit_api")
local logger = require("logger")

local HeadersFile = {}

local FILE_NAME = "bookorbit_headers.txt"

function HeadersFile.path()
    local DataStorage = require("datastorage")
    return DataStorage:getSettingsDir() .. "/" .. FILE_NAME
end

-- Returns the normalized server named by a single "# Server: URL" line, or
-- nil when the directive is missing or repeated.
function HeadersFile.serverUrl(text)
    if type(text) ~= "string" then return nil end
    local found
    for line in (text .. "\n"):gmatch("([^\n]*)\n") do
        local clean = line:gsub("\r$", "")
        if clean:match("^%s*#%s*[Ss]erver%s*:") then
            if found then return nil end
            local server = clean:match("^%s*#%s*[Ss]erver%s*:%s*(.-)%s*$")
            local normalized = BookOrbitApi.normalizeServerUrl(server)
            if not normalized or not normalized:match("^https://") then return nil end
            found = normalized
        end
    end
    return found
end

-- Returns a list of { name, value } pairs in file order. Lines that fail
-- validation are skipped with a warning rather than failing the whole file.
function HeadersFile.parse(text)
    local entries = {}
    if type(text) ~= "string" then return entries end
    for line in (text .. "\n"):gmatch("([^\n]*)\n") do
        local trimmed = line:gsub("\r$", ""):match("^%s*(.-)%s*$")
        if trimmed ~= "" and trimmed:sub(1, 1) ~= "#" then
            local name, value = trimmed:match("^([^:]+):(.*)$")
            local clean_name, clean_value = BookOrbitApi.validateCustomHeader(name, value)
            if clean_name and clean_value then
                entries[#entries + 1] = { name = clean_name, value = clean_value }
            else
                logger.warn("BookOrbit: ignoring an invalid line in the headers file")
            end
        end
    end
    return entries
end

function HeadersFile.readText(path)
    local file = io.open(path or HeadersFile.path(), "r")
    if not file then return nil end
    local text = file:read("*a")
    file:close()
    return text
end

function HeadersFile.load(path)
    local text = HeadersFile.readText(path)
    if text == nil then return {} end
    return HeadersFile.parse(text)
end

-- Saved headers first, then file headers, so a file entry replaces a saved
-- header with the same name regardless of case.
function HeadersFile.merge(saved_headers, file_headers)
    local out, by_lower = {}, {}
    local function put(name, value)
        local clean_name, clean_value = BookOrbitApi.validateCustomHeader(name, value)
        if not clean_name then return end
        local key = clean_name:lower()
        if by_lower[key] and by_lower[key] ~= clean_name then
            out[by_lower[key]] = nil
        end
        by_lower[key] = clean_name
        out[clean_name] = clean_value
    end
    for name, value in pairs(saved_headers or {}) do put(name, value) end
    for _, entry in ipairs(file_headers or {}) do put(entry.name, entry.value) end
    return out
end

-- Known access gates, identified by the exact pair of header names they use.
local GATE_NAMES = {
    { id = "cloudflare", names = { "CF-Access-Client-Id", "CF-Access-Client-Secret" } },
    { id = "pangolin", names = { "P-Access-Token-Id", "P-Access-Token" } },
}

-- Returns the gate whose two header names are the only ones set ("none" when
-- empty), plus a list of incomplete pairs for headers that look like one gate
-- but are missing its partner. Incomplete pairs stay custom headers with a
-- warning rather than being treated as the gate.
function HeadersFile.gateOf(custom_headers)
    local lower = {}
    if type(custom_headers) == "table" then
        for name, value in pairs(custom_headers) do
            if type(name) == "string" and type(value) == "string" and value ~= "" then
                lower[name:lower()] = name
            end
        end
    end
    local count = 0
    for _ in pairs(lower) do count = count + 1 end
    if count == 0 then return "none", {} end

    for _, gate in ipairs(GATE_NAMES) do
        local first, second = gate.names[1]:lower(), gate.names[2]:lower()
        if count == 2 and lower[first] and lower[second] then
            return gate.id, {}
        end
    end

    local partials = {}
    for _, gate in ipairs(GATE_NAMES) do
        local first, second = gate.names[1], gate.names[2]
        local has_first = lower[first:lower()] ~= nil
        local has_second = lower[second:lower()] ~= nil
        if has_first ~= has_second then
            partials[#partials + 1] = {
                gate = gate.id,
                present = has_first and lower[first:lower()] or lower[second:lower()],
                missing = has_first and second or first,
            }
        end
    end
    return "headers", partials
end

return HeadersFile
