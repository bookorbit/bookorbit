local file = assert(io.open("koreader-plugin/bookorbit.koplugin/main.lua"))
local source = file:read("*a")
file:close()

local function extract(first_pattern, last_pattern)
    local block = assert(source:match("(" .. first_pattern .. ".-)\n" .. last_pattern))
    return block
end

local headers_text = nil
local headers_removed = 0
local headers_remove_ok = true
local provision_removed = 0
local flush_count = 0
local fingerprint_at_headers_remove
local settings = {}
local provision

local BookOrbitHeadersFile = {
    path = function() return "/tmp/bookorbit_headers.txt" end,
    readText = function() return headers_text end,
    serverUrl = function(text)
        local found
        for line in tostring(text or ""):gmatch("[^\n]+") do
            local url = line:match("^#%s*[Ss]erver%s*:%s*(%S+)%s*$")
            if url then
                if found then return nil end
                found = url
            end
        end
        return found
    end,
    parse = function(text)
        local entries = {}
        for line in tostring(text or ""):gmatch("[^\n]+") do
            local name, value = line:match("^([^:]+):%s*(.-)%s*$")
            if name and line:sub(1, 1) ~= "#" then entries[#entries + 1] = { name = name, value = value } end
        end
        return entries
    end,
    merge = function(saved, file_headers)
        local out = {}
        for name, value in pairs(saved or {}) do out[name] = value end
        for _, entry in ipairs(file_headers or {}) do out[entry.name] = entry.value end
        return out
    end,
}

local function md5(value)
    return "md5:" .. tostring(value)
end

local BookOrbit = {}

local env = setmetatable({
    BookOrbit = BookOrbit,
    BookOrbitHeadersFile = BookOrbitHeadersFile,
    G_reader_settings = {
        flush = function() flush_count = flush_count + 1 end,
    },
    logger = { info = function() end, warn = function() end },
    md5 = md5,
    _ = function(value, ...) return value end,
    T = function(template, ...) return template end,
    Toast = { show = function() end },
    UIManager = { nextTick = function(_, callback) callback() end },
    PROVISION_FILE = "bookorbit_provision.lua",
    setfenv = function() end,
    loadfile = function() return function() return provision end end,
    os = {
        remove = function(path)
            if path == BookOrbitHeadersFile.path() then
                fingerprint_at_headers_remove = settings.headers_file_fingerprint
                if not headers_remove_ok then return nil end
                headers_removed = headers_removed + 1
                headers_text = nil
                return true
            end
            if path == "/plugin/bookorbit_provision.lua" then
                provision_removed = provision_removed + 1
                return true
            end
            return nil
        end,
    },
}, { __index = _G })

env.BookOrbitApi = {
    normalizeServerUrl = function(value) return value end,
    normalizeCustomHeaders = function(raw)
        local out = {}
        for name, value in pairs(raw or {}) do
            if type(name) == "string" and type(value) == "string" then out[name] = value end
        end
        return out
    end,
    validateCustomHeader = function(name, value)
        if type(name) ~= "string" or type(value) ~= "string" then return nil, nil, "invalid" end
        return name, value
    end,
    findCustomHeader = function(headers, name)
        if type(headers) ~= "table" or type(name) ~= "string" then return nil end
        local wanted = name:lower()
        for key in pairs(headers) do
            if type(key) == "string" and key:lower() == wanted then return key end
        end
        return nil
    end,
}

local chunk = assert(loadstring(extract("function BookOrbit:headersForServer", "function BookOrbit:newClient") .. "\nreturn BookOrbit"))
setfenv(chunk, env)
chunk()

chunk = assert(loadstring(extract("function BookOrbit:applyProvision", "function BookOrbit:apiOpts") .. "\nreturn BookOrbit"))
setfenv(chunk, env)
chunk()

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)))
    end
end

local function newPlugin(values)
    settings = values or {}
    local plugin = setmetatable({ settings = settings, path = "/plugin", refreshes = 0 }, { __index = BookOrbit })
    function plugin:clearCustomHeaders()
        self.settings.custom_headers = nil
        self.settings.custom_headers_server_url = nil
    end
    function plugin:refreshActiveCatalogApi()
        self.refreshes = self.refreshes + 1
    end
    return plugin
end

-- A headers file is left alone until a server address exists.
headers_text = "# Server: https://a.example/api/v1\nX-Gate: file-value\n"
local plugin = newPlugin({ server_url = nil, custom_headers = nil })
plugin:applyHeadersFile()
assertEqual(headers_text, "# Server: https://a.example/api/v1\nX-Gate: file-value\n", "no server leaves the headers file in place")
assertEqual(plugin.settings.custom_headers, nil, "no server imports no headers")

-- Unassigned saved headers are not sent to an arbitrary sign-in address.
plugin = newPlugin({
    server_url = nil,
    custom_headers = { ["X-Gate"] = "unassigned" },
    custom_headers_server_url = nil,
})
assertEqual(plugin:headersForSignIn("https://b.example/api/v1"), nil,
    "unassigned headers are not sent to an unconfirmed address")
assertEqual(plugin:adoptUnassignedHeaders("https://b.example/api/v1"), true,
    "unassigned headers can be adopted by the confirmed server")
assertEqual(plugin.settings.custom_headers_server_url, "https://b.example/api/v1",
    "adoption binds headers to the confirmed server")

-- Sign-in to another server previews its file headers without changing A's state.
headers_text = "# Server: https://b.example/api/v1\nX-Gate: b-value\n"
headers_removed = 0
plugin = newPlugin({
    server_url = "https://a.example/api/v1",
    username = "reader",
    userkey = "key",
    custom_headers = { ["X-Gate"] = "a-value" },
    custom_headers_server_url = "https://a.example/api/v1",
})
local sign_in_headers = plugin:headersForSignIn("https://b.example/api/v1")
assertEqual(sign_in_headers["X-Gate"], "b-value", "sign-in preview uses the headers file")
assertEqual(plugin.settings.custom_headers["X-Gate"], "a-value", "sign-in preview keeps the saved server's headers")
assertEqual(plugin.settings.custom_headers_server_url, "https://a.example/api/v1", "sign-in preview keeps the saved association")
assertEqual(headers_text, "# Server: https://b.example/api/v1\nX-Gate: b-value\n", "sign-in preview does not remove the headers file")
assertEqual(headers_removed, 0, "sign-in preview removes nothing")

-- Committing a successful sign-in binds the preview and consumes the file once.
headers_remove_ok = true
fingerprint_at_headers_remove = nil
plugin:commitHeadersForServer("https://b.example/api/v1")
assertEqual(plugin.settings.custom_headers["X-Gate"], "b-value", "successful sign-in saves the preview headers")
assertEqual(plugin.settings.custom_headers_server_url, "https://b.example/api/v1", "successful sign-in binds the new server")
assertEqual(headers_text, nil, "successful sign-in removes the headers file")
assertEqual(headers_removed, 1, "successful sign-in consumes the file once")
assertEqual(plugin.settings.headers_file_fingerprint, nil, "successful import clears its fingerprint")
assertEqual(fingerprint_at_headers_remove, md5("# Server: https://b.example/api/v1\nX-Gate: b-value\n"), "import persists its fingerprint before removing the file")

-- A headers file naming another server is ignored and left in place.
headers_text = "# Server: https://other.example/api/v1\nX-Gate: other-value\n"
headers_removed = 0
plugin = newPlugin({ server_url = "https://a.example/api/v1", custom_headers = nil })
plugin:applyHeadersFile()
assertEqual(plugin.settings.custom_headers, nil, "a file for another server is not imported")
assertEqual(headers_text, "# Server: https://other.example/api/v1\nX-Gate: other-value\n",
    "a file for another server is left in place")
assertEqual(headers_removed, 0, "a file for another server is not removed")
local mismatch_headers = plugin:headersForSignIn("https://a.example/api/v1")
assertEqual(mismatch_headers, nil, "sign-in does not send a file for another server")

-- A file for this server with no valid header lines is left in place to be corrected.
headers_text = "# Server: https://a.example/api/v1\nX-Gate = typo\n"
headers_removed = 0
plugin = newPlugin({ server_url = "https://a.example/api/v1", custom_headers = nil })
plugin:applyHeadersFile()
assertEqual(headers_removed, 0, "a file with no valid headers is not removed")
assertEqual(headers_text, "# Server: https://a.example/api/v1\nX-Gate = typo\n", "a file with no valid headers stays in place")
assertEqual(plugin.settings.headers_file_fingerprint, nil, "a file with no valid headers is not marked imported")
plugin:headersForSignIn("https://a.example/api/v1")
assertEqual(plugin.pending_headers and plugin.pending_headers.file_fingerprint or nil, nil,
    "sign-in does not plan to consume a file with no valid headers")

-- A failed removal keeps the fingerprint and does not re-import the leftover file over later edits.
headers_text = "# Server: https://a.example/api/v1\nX-Gate: original\n"
headers_removed = 0
headers_remove_ok = false
plugin = newPlugin({ server_url = "https://a.example/api/v1", custom_headers = nil })
plugin:applyHeadersFile()
assertEqual(plugin.settings.custom_headers["X-Gate"], "original", "failed removal still keeps imported headers")
local failed_fingerprint = md5("# Server: https://a.example/api/v1\nX-Gate: original\n")
assertEqual(plugin.settings.headers_file_fingerprint, failed_fingerprint, "failed removal keeps the fingerprint")
plugin.settings.custom_headers["X-Gate"] = "edited"
headers_remove_ok = true
plugin:applyHeadersFile()
assertEqual(plugin.settings.custom_headers["X-Gate"], "edited", "leftover file does not overwrite later edits")
assertEqual(headers_text, nil, "leftover file is removed when the importer sees it again")
assertEqual(plugin.settings.headers_file_fingerprint, nil, "removing the leftover file clears the fingerprint")

-- Header edits only touch the current server's association.
plugin = newPlugin({
    server_url = "https://b.example/api/v1",
    custom_headers = { Old = "a-secret" },
    custom_headers_server_url = "https://a.example/api/v1",
})
plugin:setCustomHeader("New", "value")
assertEqual(plugin.settings.custom_headers["New"], "value", "a header edit adds the new header")
assertEqual(plugin.settings.custom_headers.Old, nil, "a header edit cannot reassign another server's header")
assertEqual(plugin.settings.custom_headers_server_url, "https://b.example/api/v1", "a header edit binds only to the current server")

plugin = newPlugin({
    server_url = "https://a.example/api/v1",
    custom_headers = { ["x-gate"] = "value" },
    custom_headers_server_url = "https://a.example/api/v1",
})
plugin:removeCustomHeader("X-Gate")
assertEqual(next(plugin.settings.custom_headers), nil, "a header removal compares names case-insensitively")

-- Provision fingerprints keep the legacy input when custom_headers is absent.
provision = { server_url = "https://a.example/api/v1", username = "reader", userkey = "key", generated_at = 100 }
plugin = newPlugin({})
plugin:applyProvision()
assertEqual(plugin.settings.provision_fingerprint,
    md5(table.concat({ "https://a.example/api/v1", "reader", "key", "100" }, "\0")),
    "a provision without custom headers keeps the legacy fingerprint")
assertEqual(provision_removed, 1, "the provision file is removed after applying")

provision = {
    server_url = "https://a.example/api/v1", username = "reader", userkey = "key", generated_at = 100,
    custom_headers = { ["X-Gate"] = "value" },
}
plugin = newPlugin({})
plugin:applyProvision()
assertEqual(plugin.settings.provision_fingerprint,
    md5(table.concat({ "https://a.example/api/v1", "reader", "key", "100", "headers", "X-Gate=value" }, "\0")),
    "a provision with custom headers includes the header marker and values")

provision = {
    server_url = "https://a.example/api/v1", username = "reader", userkey = "key", generated_at = 100,
    custom_headers = {},
}
plugin = newPlugin({})
plugin:applyProvision()
assertEqual(plugin.settings.provision_fingerprint,
    md5(table.concat({ "https://a.example/api/v1", "reader", "key", "100", "headers" }, "\0")),
    "an explicitly empty header set differs from an absent field")

print("bookorbit_headers_lifecycle_test.lua: ok")
