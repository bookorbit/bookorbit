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

return HeadersFile
