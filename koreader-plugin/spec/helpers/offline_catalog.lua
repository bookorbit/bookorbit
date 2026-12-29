-- Gives a catalog the real bookorbit_catalog_offline mixin. What the mixin loads
-- is stubbed only where the spec has not loaded its own first, and the store is
-- one in memory (fake_offline_store.lua), so no spec needs SQLite for it.

local FakeOfflineStore = require("helpers/fake_offline_store")

local function noop() end

return function(catalog)
    local defaults = {
        ["ui/network/manager"] = { isConnected = function() return true end },
        ["ui/trapper"] = { wrap = function(_, fn) return fn() end },
        ["ui/uimanager"] = { scheduleIn = noop, nextTick = noop, tickAfterNext = noop },
        ["datetime"] = {},
        ["logger"] = {},
        ["bookorbit_state_manager"] = { hasOnDeviceMaps = function() return true end },
        ["bookorbit_catalog_lists"] = { SEARCH_LIMITS = { entries = 12, books = 48 } },
        ["bookorbit_catalog_util"] = {
            cloneParams = function(params)
                local copy = {}
                for key, value in pairs(params or {}) do copy[key] = value end
                return copy
            end,
        },
        ["bookorbit_offline_library"] = {},
        ["bookorbit_offline_store"] = FakeOfflineStore,
    }
    for name, stub in pairs(defaults) do
        if package.loaded[name] == nil then package.loaded[name] = stub end
    end
    local logger = package.loaded["logger"]
    logger.warn = logger.warn or noop
    require("bookorbit_catalog_offline").install(catalog)
    catalog:initOffline()
    return catalog
end
