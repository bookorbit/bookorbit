package.loaded["gettext"] = function(text)
    return text
end

package.loaded["ffi/util"] = {
    template = function(text, value)
        return text:gsub("%%1", tostring(value))
    end,
}

local ignored_input = {}
package.loaded["device"] = {
    model = "test-device",
    setIgnoreInput = function(_, value)
        table.insert(ignored_input, value)
    end,
}

local shown = {}
local scheduled = {}
package.loaded["ui/uimanager"] = {
    show = function(_, widget)
        table.insert(shown, widget)
    end,
    scheduleIn = function(_, _, callback)
        table.insert(scheduled, callback)
    end,
}
package.loaded["ui/widget/infomessage"] = { new = function(_, opts) return opts end }
package.loaded["ui/widget/inputdialog"] = {}
package.loaded["ui/widget/multiinputdialog"] = {}
package.loaded["ui/network/manager"] = {}
package.loaded["ui/widget/notification"] = {}
package.loaded["ffi/sha2"] = { md5 = function(value) return "md5:" .. value end }
package.loaded["util"] = {
    trim = function(value)
        return tostring(value or ""):match("^%s*(.-)%s*$")
    end,
}

local auth_result = { authorized = "OK" }
local created_clients = {}
for _, name in ipairs({ "socketutil", "socket", "ltn12", "socket.http", "rapidjson", "logger", "libs/libkoreader-lfs" }) do
    package.loaded[name] = {}
end
package.loaded["bookorbit_highlight_diagnostics"] = {}
local forgotten = 0
package.loaded["bookorbit_offline_store"] = { removeAll = function() forgotten = forgotten + 1 end }
package.loaded["bookorbit_sweep"] = {
    syncStatus = function()
        return { lastSweepAt = 0, matched = 0, unmatched = 0 }
    end,
}

G_reader_settings = { flush = function() end }

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path

local BookOrbitApi = require("bookorbit_api")
BookOrbitApi.new = function(opts)
    table.insert(created_clients, opts)
    return {
        auth = function()
            if auth_result then return auth_result end
            return nil, 401
        end,
    }
end
local MainMenu = require("bookorbit_main_menu")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)))
    end
end

local function newPlugin()
    local applied_api = {}
    local refreshes = 0
    local plugin = {
        SYNC_STRATEGY = { PROMPT = 1, SILENT = 2, DISABLE = 3 },
        settings = {
            server_url = "https://old.example/api/v1",
            username = "old-user",
            userkey = "old-key",
            catalog_dashboard_cache = { displayName = "Previous account" },
            catalog_detail_cache = { previous = {} },
        },
        apiOpts = function(self, background_requests)
            return {
                server_url = self.settings.server_url,
                username = self.settings.username,
                userkey = self.settings.userkey,
                background_requests = background_requests == true,
            }
        end,
        catalog_browser = {
            setApi = function(_, api)
                table.insert(applied_api, api)
            end,
            refreshCurrent = function()
                refreshes = refreshes + 1
            end,
        },
    }
    MainMenu.install(plugin)
    return plugin, applied_api, function() return refreshes end
end

local plugin, applied_api, refreshCount = newPlugin()
local menu_updates = 0
local menu = { updateItems = function() menu_updates = menu_updates + 1 end }

plugin:doLogin("new-user", "new-password", menu)
assertEqual(plugin.settings.username, "new-user", "successful login stores the username")
assertEqual(plugin.settings.userkey, "md5:new-password", "successful login stores the derived key")
assertEqual(plugin.settings.catalog_dashboard_cache, nil, "account switch discards the previous dashboard")
assertEqual(plugin.settings.catalog_detail_cache, nil, "account switch discards previous details")
assertEqual(forgotten, 1, "account switch deletes the books kept for browsing offline")
assertEqual(#applied_api, 1, "successful login rebinds the active catalog")
assertEqual(applied_api[1].username, "new-user", "catalog receives the new username")
assertEqual(applied_api[1].userkey, "md5:new-password", "catalog receives the new key")
assertEqual(applied_api[1].background_requests, true, "catalog keeps background requests enabled")
assertEqual(refreshCount(), 1, "successful login refreshes the visible catalog")
assertEqual(menu_updates, 1, "successful login refreshes the account menu")
assertEqual(ignored_input[1], true, "login suppresses input while authenticating")
assertEqual(ignored_input[2], false, "login restores input after authenticating")

plugin.settings.catalog_dashboard_cache = { displayName = "Signed-out account" }
plugin:logout(menu)
assertEqual(plugin.settings.catalog_dashboard_cache, nil, "logout discards the cached dashboard")
assertEqual(forgotten, 2, "logout deletes the books kept for browsing offline")
assertEqual(plugin.settings.userkey, nil, "logout clears the stored key")
assertEqual(#applied_api, 2, "logout rebinds the active catalog")
assertEqual(applied_api[2].userkey, nil, "logout invalidates the catalog client key")
assertEqual(refreshCount(), 1, "logout does not issue an authenticated refresh")
assertEqual(menu_updates, 2, "logout refreshes the account menu")

plugin.settings.catalog_dashboard_cache = { displayName = "Previous server" }
plugin:applyServerAddress("https://new.example/api/v1")
assertEqual(plugin.settings.catalog_dashboard_cache, nil, "server change discards the previous dashboard")
assertEqual(forgotten, 3, "server change deletes the books kept for browsing offline")
assertEqual(plugin.settings.server_url, "https://new.example/api/v1", "server change updates settings")
assertEqual(#applied_api, 3, "server change rebinds the active catalog")
assertEqual(applied_api[3].server_url, "https://new.example/api/v1", "catalog receives the new server")
assertEqual(refreshCount(), 1, "server change does not make an implicit request")

plugin.catalog_browser = nil
plugin:applyServerAddress("https://closed.example/api/v1")
assertEqual(plugin.settings.server_url, "https://closed.example/api/v1", "server change works without an open catalog")
assertEqual(#applied_api, 3, "closed catalog needs no client rebind")

plugin, applied_api, refreshCount = newPlugin()
forgotten = 0
local original = plugin.settings.server_url
local headers = { ["X-Gate"] = "saved" }
plugin.settings.custom_headers = headers
plugin.settings.custom_headers_server_url = original
plugin:applyServerAddress("https://OLD.example:443/api/v1")
assertEqual(plugin.settings.server_url, original, "an equivalent edit preserves the cache key")
assertEqual(plugin.settings.custom_headers, headers, "an equivalent edit keeps headers")
assertEqual(plugin.settings.username, "old-user", "an equivalent edit keeps the username")
assertEqual(applied_api[1].userkey, "old-key", "an equivalent edit keeps the catalog signed in")
assertEqual(forgotten, 0, "an equivalent edit keeps offline books")

for _, destination in ipairs({ "https://new.example/api/v1", "https://old.example/other/api/v1" }) do
    plugin, applied_api, refreshCount = newPlugin()
    plugin.settings.custom_headers = headers
    plugin.settings.custom_headers_server_url = original
    plugin.pending_headers = { server_url = original, headers = headers }
    local imported
    function plugin:applyHeadersFile(url)
        assertEqual(self.settings.username, nil, "clear the username before import")
        assertEqual(self.settings.userkey, nil, "clear the key before import")
        assertEqual(self.settings.custom_headers, nil, "clear old headers before import")
        assertEqual(self.pending_headers, nil, "discard the old sign-in preview")
        imported = url
    end
    plugin:applyServerAddress(destination)
    assertEqual(imported, destination, "import for the new server")
    assertEqual(applied_api[1].username, nil, "the new catalog receives no previous username")
    assertEqual(applied_api[1].userkey, nil, "the new catalog receives no previous key")
    assertEqual(refreshCount(), 0, "switching servers waits for sign-in")
end

plugin, applied_api, refreshCount = newPlugin()
package.loaded["bookorbit_toast"] = { show = function() end }
local attempted = "https://OLD.example:443/api/v1"
plugin.pending_headers = { server_url = attempted, headers = headers }
local committed
function plugin:commitHeadersForServer(url)
    committed = url
end
plugin:completeSignIn(attempted, "old-user", "renewed-key")
assertEqual(committed, attempted, "sign-in commits headers for the attempted address")
assertEqual(plugin.settings.server_url, original, "equivalent sign-in preserves the sync file")
assertEqual(applied_api[1].server_url, original, "the catalog retains the account URL")
assertEqual(applied_api[1].userkey, "renewed-key", "the verified key still updates")
assertEqual(plugin.settings.catalog_dashboard_cache.displayName, "Previous account", "keep the cache")

plugin, applied_api, refreshCount = newPlugin()
plugin:completeSignIn("https://new.example/api/v1", "verified", "verified-key")
assertEqual(applied_api[1].server_url, "https://new.example/api/v1", "a different server replaces the URL")
assertEqual(applied_api[1].username, "verified", "successful sign-in uses the verified account")
assertEqual(applied_api[1].userkey, "verified-key", "successful sign-in uses the new key")
assertEqual(refreshCount(), 1, "verified sign-in refreshes the catalog")

plugin, applied_api, refreshCount = newPlugin()
auth_result = nil
forgotten = 0
plugin:doLogin("rejected-user", "wrong-password")
assertEqual(plugin.settings.username, "old-user", "failed login preserves the previous username")
assertEqual(plugin.settings.userkey, "old-key", "failed login preserves the previous key")
assertEqual(plugin.settings.catalog_dashboard_cache.displayName, "Previous account", "failed login preserves the current account cache")
assertEqual(forgotten, 0, "failed login keeps the books kept for browsing offline")
assertEqual(#applied_api, 0, "failed login does not replace the catalog client")
assertEqual(refreshCount(), 0, "failed login does not refresh the catalog")
assertEqual(shown[#shown].text, "Login failed. Create or check your KOReader credentials in BookOrbit web settings.",
    "failed login shows the credential error")

print("bookorbit_catalog_auth_lifecycle_test: ok")
