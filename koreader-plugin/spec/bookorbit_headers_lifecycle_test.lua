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

local warnings = 0
local BookOrbitHeadersFile

local function md5(value)
    return "md5:" .. tostring(value)
end

local BookOrbit = {}

local env = setmetatable({
    BookOrbit = BookOrbit,
    G_reader_settings = {
        flush = function() flush_count = flush_count + 1 end,
    },
    logger = { info = function() end, warn = function() end },
    md5 = md5,
    _ = function(value, ...) return value end,
    T = function(template, ...) return template end,
    Toast = { show = function() end, error = function() warnings = warnings + 1 end },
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
            if path == "plugin/bookorbit_provision.lua" then
                provision_removed = provision_removed + 1
                return true
            end
            return nil
        end,
    },
}, { __index = _G })

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path
package.loaded["util"] = { trim = function(value) return value:match("^%s*(.-)%s*$") end }
for _, name in ipairs({ "socketutil", "socket", "ltn12", "socket.http", "rapidjson", "logger", "libs/libkoreader-lfs" }) do
    package.loaded[name] = {}
end
env.BookOrbitApi = require("bookorbit_api")
package.loaded["datastorage"] = { getSettingsDir = function() return "settings" end }
BookOrbitHeadersFile = dofile("koreader-plugin/bookorbit.koplugin/bookorbit_headers_file.lua")
BookOrbitHeadersFile.readText = function() return headers_text end
env.BookOrbitHeadersFile = BookOrbitHeadersFile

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
    local plugin = setmetatable({ settings = settings, path = "plugin", refreshes = 0 }, { __index = BookOrbit })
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

headers_text = "# Server: https://A.example:443/Library/api/v1/koreader/\nX-Gate: imported\n"
plugin = newPlugin({ server_url = "https://a.example/Library/api/v1" })
assertEqual(plugin:headersForSignIn("https://a.example/library/api/v1"), nil, "paths are case-sensitive")
assertEqual(plugin:headersForSignIn("https://a.example:8443/Library/api/v1"), nil, "ports must match")
plugin:applyHeadersFile()
assertEqual(plugin.settings.custom_headers["X-Gate"], "imported", "an explicit default port matches")
assertEqual(headers_text, nil, "a matching file is consumed")
local preview = plugin:headersForSignIn("https://A.example:443/Library/api/v1")
assertEqual(preview["X-Gate"], "imported", "equivalent sign-in addresses share saved headers")
assertEqual(plugin:headersForServer("https://a.example/other/api/v1"), nil, "headers stay within the API base")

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

-- A malformed rotation must not mix a new ID with an old secret, even during sign-in.
local server = "https://a.example/api/v1"
local saved = { ["CF-Access-Client-Id"] = "old", ["CF-Access-Client-Secret"] = "old-secret" }
plugin = newPlugin({ server_url = server, custom_headers = saved, custom_headers_server_url = server })
for _, bad_line in ipairs({ "CF-Access-Client-Secret = typo", "" }) do
    headers_text = "# Server: " .. server .. "\nCF-Access-Client-Id: new\n" .. bad_line .. "\n"
    local before = warnings
    plugin:applyHeadersFile()
    assertEqual(warnings, before + 1, "a rejected import warns the user")
    assertEqual(plugin.settings.custom_headers["CF-Access-Client-Id"], "old", "no partial replacement")
    local preview = plugin:headersForSignIn(server)
    assertEqual(preview["CF-Access-Client-Id"], "old", "sign-in keeps the saved ID")
    plugin:commitHeadersForServer(server)
    assertEqual(headers_removed, 0, "a malformed rotation stays on disk")
end
headers_text = "# Server: " .. server .. "\nX-Gate: first\n"
plugin:headersForSignIn(server)
headers_text = "# Server: " .. server .. "\nX-Gate: second\n"
plugin:commitHeadersForServer(server)
assertEqual(headers_removed, 0, "a file changed during sign-in is not deleted")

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

local old = { ["X-Gate"] = "saved" }
plugin = newPlugin({
    server_url = server, username = "reader", userkey = "old-key",
    custom_headers = old, custom_headers_server_url = server, provision_fingerprint = "original",
})
local oversized = {}
for index = 1, 33 do oversized["X-" .. index] = "value" end
for _, invalid in ipairs({
    { "http://a.example", { ["X-New"] = "value" } },
    { server, false },
    { server, { ["X-New"] = "value", ["X-Auth-Key"] = "reserved" } },
    { server, { ["X-New"] = "value", ["x-new"] = "duplicate" } },
    { server, { { name = "X-New", value = "value" }, { name = "Bad Name", value = "bad" } } },
    { server, { ["CF-Access-Client-Id"] = "partial" } },
    { server, oversized },
}) do
    local removed, flushed, warned = provision_removed, flush_count, warnings
    provision = {
        server_url = invalid[1], username = "new-user", userkey = "new-key",
        generated_at = 101, custom_headers = invalid[2],
    }
    plugin:applyProvision()
    assertEqual(plugin.settings.server_url, server, "invalid provision preserves server")
    assertEqual(plugin.settings.username, "reader", "invalid provision preserves account")
    assertEqual(plugin.settings.userkey, "old-key", "invalid provision preserves key")
    assertEqual(plugin.settings.custom_headers, old, "invalid provision preserves saved headers")
    assertEqual(plugin.settings.provision_fingerprint, "original", "invalid provision stays pending")
    assertEqual(provision_removed, removed, "invalid provision is left on disk")
    assertEqual(flush_count, flushed, "invalid provision writes nothing")
    assertEqual(warnings, warned + 1, "invalid provision warns the user")
end
provision.custom_headers = { { name = "X-New", value = "new" } }
plugin:applyProvision()
assertEqual(plugin.settings.custom_headers["X-New"], "new", "a corrected list applies")
provision.server_url = "https://A.example:443"
provision.custom_headers = nil
provision.userkey = "rotated"
plugin:applyProvision()
assertEqual(plugin.settings.server_url, server, "equivalent provisioning keeps the original sync file")
assertEqual(plugin.settings.userkey, "rotated", "equivalent provisioning updates the key")
assertEqual(plugin:headersForServer()["X-New"], "new", "equivalent provisioning keeps the headers")
provision.server_url = "http://a.example"
provision.custom_headers = {}
plugin:applyProvision()
assertEqual(next(plugin.settings.custom_headers), nil, "explicit clearing works even on HTTP")
assertEqual(plugin.settings.server_url, "http://a.example/api/v1", "no gateway headers required on HTTP")

print("bookorbit_headers_lifecycle_test.lua: ok")
