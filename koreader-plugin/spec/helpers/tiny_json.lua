-- The part of KOReader's rapidjson a spec needs to write a value to a file and
-- read it back. An empty table is an object unless the caller passes
-- empty_table_as_array, as in the real one.

local TinyJson = { null = setmetatable({}, { __tostring = function() return "null" end }) }

local ESCAPES = { ['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }
local UNESCAPES = { n = "\n", r = "\r", t = "\t", b = "\b", f = "\f" }

local function quoted(text)
    return '"' .. text:gsub('[%c"\\]', function(char) return ESCAPES[char] or string.format("\\u%04x", char:byte()) end) .. '"'
end

local function encode(value, opts)
    local kind = type(value)
    if value == TinyJson.null then return "null" end
    if kind == "string" then return quoted(value) end
    if kind == "number" then return (string.format("%.17g", value)) end
    if kind == "boolean" then return tostring(value) end
    if kind ~= "table" then error("cannot encode a " .. kind) end
    local parts = {}
    if #value > 0 or next(value) == nil and opts.empty_table_as_array then
        for _, item in ipairs(value) do table.insert(parts, encode(item, opts)) end
        return "[" .. table.concat(parts, ",") .. "]"
    end
    for key, item in pairs(value) do
        if type(key) ~= "string" then error("cannot encode a key that is a " .. type(key)) end
        table.insert(parts, quoted(key) .. ":" .. encode(item, opts))
    end
    return "{" .. table.concat(parts, ",") .. "}"
end

function TinyJson.encode(value, opts)
    local ok, text = pcall(encode, value, opts or {})
    if ok then return text end
    return nil, text
end

local function decodeAt(text, at)
    at = text:match("^%s*()", at)
    local char = text:sub(at, at)
    if char == '"' then
        local from = at + 1
        local to = from
        while text:sub(to, to) ~= '"' do
            if to > #text then error("unterminated string") end
            to = to + (text:sub(to, to) == "\\" and 2 or 1)
        end
        local raw = text:sub(from, to - 1):gsub("\\u00(%x%x)", function(hex) return string.char(tonumber(hex, 16)) end)
        return raw:gsub("\\(.)", function(escaped) return UNESCAPES[escaped] or escaped end), to + 1
    elseif char == "[" or char == "{" then
        local out, close = {}, char == "[" and "]" or "}"
        at = text:match("^%s*()", at + 1)
        while text:sub(at, at) ~= close do
            local key, value
            if close == "}" then
                key, at = decodeAt(text, at)
                at = text:match("^%s*:()", at) or error("missing colon")
            else
                key = #out + 1
            end
            value, at = decodeAt(text, at)
            out[key] = value
            at = text:match("^%s*,?%s*()", at)
            if at > #text then error("unterminated value") end
        end
        return out, at + 1
    end
    for word, value in pairs({ ["true"] = true, ["false"] = false, null = TinyJson.null }) do
        if text:sub(at, at + #word - 1) == word then return value, at + #word end
    end
    local number, after = text:match("^(%-?%d+%.?%d*[eE]?[%+%-]?%d*)()", at)
    if not number then error("invalid value at " .. at) end
    return tonumber(number), after
end

function TinyJson.decode(text)
    local ok, value, after = pcall(decodeAt, text, 1)
    if not ok then return nil, value end
    if text:match("^%s*()", after) <= #text then return nil, "trailing text" end
    return value
end

return TinyJson
