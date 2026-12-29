local file = assert(io.open("koreader-plugin/bookorbit.koplugin/bookorbit_settings_page.lua"))
local source = file:read("*a")
file:close()
local pageSrc = assert(source:match("(local function sortedHeaderNames.-)\nlocal function recheckRow"))
local actionSrc = assert(source:match("(local function onAction.-)\nlocal function onBack"))

local function trim(value)
    return tostring(value or ""):match("^%s*(.-)%s*$")
end

local function validateCustomHeader(name, value)
    name, value = trim(name), trim(value)
    if name == "" or value == "" then return nil end
    return name, value
end

local function findCustomHeader(headers, name)
    if type(headers) ~= "table" or type(name) ~= "string" then return nil end
    local lower = name:lower()
    for key in pairs(headers) do
        if type(key) == "string" and key:lower() == lower then return key end
    end
    return nil
end

local BookOrbitApi = {
    validateCustomHeader = validateCustomHeader,
    findCustomHeader = findCustomHeader,
    normalizeServerUrl = function(value) return value end,
}
package.loaded["logger"] = { warn = function() end, info = function() end, dbg = function() end }
package.loaded["datastorage"] = { getSettingsDir = function() return "settings" end }
package.loaded["bookorbit_api"] = BookOrbitApi
local HeadersFile = dofile("koreader-plugin/bookorbit.koplugin/bookorbit_headers_file.lua")

local translate = setmetatable({
    ngettext = function(singular, plural, count) return count == 1 and singular or plural end,
}, { __call = function(_, value) return value end })

local function template(format, ...)
    local args = { ... }
    for index, value in ipairs(args) do
        format = format:gsub("%%" .. index, function() return tostring(value) end)
    end
    return format
end

local MenuUI = {
    rowsIn = function() return 100 end,
    row = function(_, options) return options end,
    group = function(_, rows) return rows end,
}

local env = setmetatable({
    HeadersFile = HeadersFile,
    BookOrbitApi = BookOrbitApi,
    MenuUI = MenuUI,
    G_reader_settings = { flush = function() end },
    _ = translate,
    T = template,
    px = function(value) return value end,
    INK = { g3 = "g3" },
    text = function(value, options) return { text = value, options = options } end,
    space = function() return {} end,
    confirm = function(_, _, _, apply) apply() end,
}, { __index = _G })
local chunk = assert(loadstring(pageSrc .. "\n" .. actionSrc .. "\nreturn onAction, headersBody"))
setfenv(chunk, env)
local action, headersBody = chunk()

local function collectRows(body)
    local rows = {}
    local function walk(node)
        if type(node) ~= "table" then return end
        if node.action then table.insert(rows, node) end
        for _, value in ipairs(node) do walk(value) end
    end
    walk(body)
    return rows
end

local function collectTexts(body)
    local texts = {}
    local function walk(node)
        if type(node) ~= "table" then return end
        if type(node.text) == "string" then table.insert(texts, node.text) end
        for _, value in ipairs(node) do walk(value) end
    end
    walk(body)
    return texts
end

local function renderedGate(page)
    local body = headersBody(page, 400, true)
    local selected = {}
    for _, row in ipairs(collectRows(body)) do
        if row.action.kind == "headers-gate" and row.radio then
            table.insert(selected, row.action.mode)
        end
    end
    assert(#selected == 1, "exactly one gate radio is selected")
    return selected[1], body
end

local function fieldLabels(body)
    local labels = {}
    for _, row in ipairs(collectRows(body)) do
        if row.action.kind == "header-edit" and row.icon == "key-round" then
            table.insert(labels, row.label)
        end
    end
    table.sort(labels)
    return labels
end

local function hasAddRow(body)
    for _, row in ipairs(collectRows(body)) do
        if row.action.kind == "header-add" then return true end
    end
    return false
end

local function makePlugin(settings)
    local plugin = { settings = settings, clears = 0, api_refreshes = 0 }
    function plugin:clearCustomHeaders()
        self.clears = self.clears + 1
        self.settings.custom_headers = nil
        self.settings.custom_headers_server_url = nil
    end
    function plugin:refreshActiveCatalogApi()
        self.api_refreshes = self.api_refreshes + 1
    end
    return plugin
end

local function copyHeaders(headers)
    if type(headers) ~= "table" then return nil end
    local out = {}
    for name, value in pairs(headers) do out[name] = value end
    return out
end

-- Every gate switch from every starting state leaves that gate selected and
-- renders its view, never snapping back to None or another gate.
local START_STATES = {
    { name = "nothing saved", headers = nil, mode = nil },
    { name = "Cloudflare chosen with no fields", headers = {}, mode = "cloudflare" },
    { name = "Cloudflare with one field", headers = { ["CF-Access-Client-Id"] = "id" }, mode = "cloudflare" },
    { name = "Cloudflare complete reopened", headers = { ["CF-Access-Client-Id"] = "id", ["CF-Access-Client-Secret"] = "sec" }, mode = nil },
    { name = "Cloudflare one field reopened", headers = { ["CF-Access-Client-Id"] = "id" }, mode = nil },
    { name = "Pangolin with one field", headers = { ["P-Access-Token-Id"] = "id" }, mode = "pangolin" },
    { name = "Custom headers with one row", headers = { ["X-Test"] = "1" }, mode = nil },
    { name = "Custom headers chosen with no rows", headers = {}, mode = "headers" },
}

local TARGETS = { "none", "cloudflare", "pangolin", "headers" }
local FIELD_LABELS = {
    cloudflare = { "Client ID", "Client secret" },
    pangolin = { "Token ID", "Token" },
}

for _, started in ipairs(START_STATES) do
    for _, target in ipairs(TARGETS) do
        local settings = {
            server_url = "https://books.example",
            custom_headers = copyHeaders(started.headers),
            custom_headers_server_url = started.headers ~= nil and "https://books.example" or nil,
        }
        local plugin = makePlugin(settings)
        local page = {
            plugin = plugin,
            catalog = {},
            header_gate_mode = started.mode,
            header_replace_on_save = false,
            refresh = function() end,
        }
        action(page, { kind = "headers-gate", mode = target })
        local label = string.format("%s -> %s", started.name, target)

        local gate, body = renderedGate(page)
        assert(gate == target, label .. " selects the target radio")
        if FIELD_LABELS[target] then
            local expected = { FIELD_LABELS[target][1], FIELD_LABELS[target][2] }
            table.sort(expected)
            local actual = fieldLabels(body)
            assert(#actual == #expected and actual[1] == expected[1] and actual[2] == expected[2], label .. " shows the gate's two fields")
            assert(not hasAddRow(body), label .. " does not offer Add header")
        else
            assert(hasAddRow(body), label .. " offers Add header")
        end
        if target == "none" then
            assert(settings.custom_headers == nil, label .. " leaves no saved headers")
            if started.headers and next(started.headers) ~= nil then
                assert(plugin.clears >= 1, label .. " clears headers through the plugin")
            end
        end
    end
end

-- The original bug: picking Cloudflare with nothing saved must show Cloudflare
-- and keep it after the first credential field is saved.
local settings = { server_url = "https://books.example" }
local plugin = makePlugin(settings)
local page = { plugin = plugin, catalog = {}, refresh = function() end }
action(page, { kind = "headers-gate", mode = "cloudflare" })
assert(renderedGate(page) == "cloudflare", "Cloudflare is selected with no saved credentials")
settings.custom_headers = { ["CF-Access-Client-Id"] = "abc" }
settings.custom_headers_server_url = settings.server_url
assert(renderedGate(page) == "cloudflare", "saving the first Cloudflare field keeps the Cloudflare view")
local body = headersBody(page, 400, true)
local missing_secret = false
for _, row in ipairs(collectRows(body)) do
    if row.label == "Client secret" and row.sub == "Not set" then missing_secret = true end
end
assert(missing_secret, "the missing Cloudflare field is shown as Not set")
settings.custom_headers["CF-Access-Client-Secret"] = "sec"
assert(renderedGate(page) == "cloudflare", "saving the second Cloudflare field keeps the Cloudflare view")


-- Reopening settings derives the view from saved headers only when the gate
-- pair is complete, and warns about an incomplete pair in Custom headers.
local reopened = {
    plugin = makePlugin({ server_url = "https://books.example", custom_headers = { ["CF-Access-Client-Id"] = "id", ["CF-Access-Client-Secret"] = "sec" } }),
    catalog = {},
    refresh = function() end,
}
assert(renderedGate(reopened) == "cloudflare", "a complete saved pair reopens on Cloudflare")

local partial = {
    plugin = makePlugin({ server_url = "https://books.example", custom_headers = { ["CF-Access-Client-Id"] = "id" } }),
    catalog = {},
    refresh = function() end,
}
local partial_gate, partial_body = renderedGate(partial)
assert(partial_gate == "headers", "an incomplete saved pair reopens on Custom headers")
local warned = false
for _, line in ipairs(collectTexts(partial_body)) do
    if line:find("CF-Access-Client-Secret", 1, true) then warned = true end
end
assert(warned, "the incomplete pair warns about the missing header")

local function subsFor(headers, server_url)
    local masked_page = { plugin = makePlugin({ server_url = server_url, custom_headers = headers }), catalog = {}, refresh = function() end }
    local body = headersBody(masked_page, 400, true)
    local subs = {}
    for _, row in ipairs(collectRows(body)) do
        if row.label then subs[row.label] = row.sub end
    end
    return subs, body
end
local subs = subsFor({ ["CF-Access-Client-Id"] = "abcd5efgh", ["CF-Access-Client-Secret"] = "0123456789abcdefWXYZ" }, "https://books.example")
assert(subs["Client ID"] == "********", "a short header value shows none of its characters")
assert(subs["Client secret"] == "********", "a long header value is fully masked")

local function warnsAboutHttps(server_url)
    local _subs, body = subsFor({}, server_url)
    for _, line in ipairs(collectTexts(body)) do
        if line:find("only sent to an HTTPS server", 1, true) then return true end
    end
    return false
end
assert(warnsAboutHttps("http://books.example"), "an http server address explains that headers are not sent")
local _http_subs, http_body = subsFor({}, "http://books.example")
assert(#collectRows(http_body) == 0, "an http server address offers no gate or header fields to fill in")
assert(not warnsAboutHttps("https://books.example"), "an https server address shows no warning")

-- Leaving the view after browsing to another gate, then reopening it, shows
-- the saved gate again with nothing pending.
local browsed = {
    plugin = makePlugin({ server_url = "https://books.example", custom_headers = { ["CF-Access-Client-Id"] = "id", ["CF-Access-Client-Secret"] = "sec" } }),
    catalog = {},
    stack = { "root" },
    refresh = function() end,
    header_gate_mode = "pangolin",
    header_replace_on_save = true,
}
action(browsed, { kind = "view", view = "headers" })
assert(renderedGate(browsed) == "cloudflare", "reopening Custom headers shows the saved gate")
assert(browsed.header_replace_on_save == false, "reopening Custom headers drops a pending replacement")

local entry
package.loaded["bookorbit_text_entry"] = { open = function(opts) entry = opts end }
action(page, { kind = "header-add" })
assert(entry.password, "adding a header masks the input by default")
action(page, { kind = "header-edit", name = "CF-Access-Client-Secret" })
assert(entry.password, "editing a header masks the input by default")

print("bookorbit_headers_gate_test.lua: ok")
