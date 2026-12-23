-- What a page that this device answered does once the server is back, a book
-- removed from one, and Home's Offline button.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;koreader-plugin/spec/?.lua;" .. package.path

local connected = true
package.loaded["gettext"] = setmetatable({}, { __call = function(_, text) return text end })
package.loaded["ffi/util"] = { template = function(text) return text end }
package.loaded["document/documentregistry"] = {}
package.loaded["util"] = {}
package.loaded["ui/network/manager"] = { isConnected = function() return connected end }
for _, name in ipairs({ "datetime", "logger", "ui/event", "ui/geometry", "ui/gesturerange", "bookorbit_board_data", "bookorbit_board_edit",
    "bookorbit_board_layout", "bookorbit_board_store", "bookorbit_board_widgets", "bookorbit_catalog_widgets", "bookorbit_detail_data",
    "bookorbit_dialog_ui", "bookorbit_menu_ui", "bookorbit_toast" }) do
    package.loaded[name] = {}
end
package.loaded["device"] = { screen = {} }
package.loaded["ui/widget/container/inputcontainer"] = { extend = function(_, value) return value end }
package.loaded["ui/widget/verticalspan"] = { extend = function(_, value) return value end }
package.loaded["bookorbit_board_metrics"] = { INK = {}, px = function(value) return value end }

-- The kit, reduced to what the header of Home says and what a tap on it does.
local function node(text, children)
    return { text = text, children = children, getSize = function() return { w = #(text or ""), h = 10 } end }
end
local function holds(_, children) return node(nil, children) end
package.loaded["bookorbit_board_ui"] = {
    text = function(value) return node(value) end,
    runs = function(parts)
        local out = {}
        for _, part in ipairs(parts) do table.insert(out, part.t) end
        return node(table.concat(out))
    end,
    fitSize = function(_, o) return o.s end,
    icon = function() return node() end, flex = function() return node() end, space = function() return node() end,
    vstack = holds, hstack = holds,
    hit = function(child, action) child.action = action.kind return child end,
    statusCluster = function(o) return o.connect and o.connect(node("Offline")) or node("Wi-Fi icon") end,
}
local installOffline = require("helpers/offline_catalog")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

-- The method as bookorbit_catalog.lua has it; the rest of it needs KOReader.
local file = assert(io.open("koreader-plugin/bookorbit.koplugin/bookorbit_catalog.lua", "rb"))
local source = assert(file:read("*a"):match("\n(function BookOrbitCatalog:onReturn%(.-\nend)\n"), "onReturn not found")
file:close()
local Catalog = {}
local chunk = assert(loadstring(source, "onReturn"))
setfenv(chunk, setmetatable({ BookOrbitCatalog = Catalog, UIManager = { nextTick = function() end } }, { __index = _G }))
chunk()

local function newCatalog(context, under)
    local catalog = {
        settings = {}, current_context = context, client = { server_url = "https://books.example.com", username = "reader" },
        stack = under and { { title = "Under", context = under, item_table = {} } } or {}, log = {},
    }
    for _, name in ipairs({ "loadDashboardRoot", "refreshCurrent", "listReload", "updateItems", "markStackDirty", "refreshOnDevice" }) do
        catalog[name] = function(self, ...) table.insert(self.log, { name = name, ... }) end
    end
    for _, name in ipairs({ "cancelThumbnailJobs", "restoreFocusOnNextUpdate", "updateReturnPath", "resetTitleBar", "switchItemTable",
        "scheduleThumbnailDownloads", "updateLeftIcon" }) do
        catalog[name] = function() end
    end
    catalog.dashboardBooks = function() return {} end
    catalog.onReturn = Catalog.onReturn
    function catalog:dashboardMode() return self.current_context.kind == "dashboard" end
    return installOffline(catalog)
end
local function did(catalog)
    local names = {}
    for _, call in ipairs(catalog.log) do table.insert(names, call.name) end
    return table.concat(names, ",")
end

-- ------------------------------------------------------ going back to a page

local function backTo(under)
    local catalog = newCatalog({ kind = "detail" }, under)
    catalog:onReturn()
    assertEqual(catalog.current_context, under, "the page under it is shown")
    return did(catalog), catalog
end
local loads, catalog = backTo({ kind = "dashboard", stale = true, answered_here = true })
assertEqual(loads, "loadDashboardRoot", "a Home from this device is loaded from the server")
assertEqual(tostring(catalog.log[1][1]) .. tostring(catalog.log[1][2].invisible), "truetrue", "in its place, behind what it shows")
loads, catalog = backTo({ kind = "books", answered_here = true, params = {} })
assertEqual(loads .. catalog.log[1][1].page .. tostring(catalog.log[1][1].connect), "listReload1nil", "so is a list, from its first page, without asking for a connection")
assertEqual((backTo({ kind = "detail", stale = true, detail = {} })), "refreshCurrent", "and a book's page")
assertEqual((backTo({ kind = "books", params = {} })), "", "one from the server stays as it was")
assertEqual((backTo({ kind = "books", params = {}, dirty = true })), "refreshCurrent", "unless something in it has changed")
assertEqual((backTo({ kind = "books", answered_here = true, params = {}, dirty = true })), "listReload", "and nothing is loaded twice")
connected = false
assertEqual((backTo({ kind = "books", answered_here = true, params = {} })), "", "still offline, this device's answer stays")
assertEqual((backTo({ kind = "books", answered_here = true, params = {}, dirty = true })), "refreshCurrent", "and is given again when something changed")

-- ----------------------------------------------- a book is removed from here

local Peek = require("bookorbit_book_peek")
package.loaded["apps/filemanager/filemanager"] = { instance = { showDeleteFileDialog = function(_, _, done) done() end } }
local StateManager = require("bookorbit_state_manager")
local function removeOn(context)
    catalog = newCatalog(context)
    StateManager.invalidate = function() table.insert(catalog.log, { name = "invalidate" }) end
    Peek.remove(catalog, "/path/to/library/dune.epub")
    return did(catalog)
end
assertEqual(removeOn({ kind = "books", answered_here = true, page = 3 }), "invalidate,markStackDirty,listReload", "it leaves a list of the books here, which is made from the files there are now")
assertEqual(catalog.log[3][1].page, 3, "which stays on its page")
assertEqual(removeOn({ kind = "books" }), "invalidate,markStackDirty,refreshOnDevice,updateItems", "a list of the server's still has it, without its mark")
assertEqual(removeOn({ kind = "dashboard", stale = true, answered_here = true }), "invalidate,markStackDirty,refreshOnDevice,updateItems", "and so does Home")

-- Deleted by something else, it is noticed as the list is drawn.
local function outOfDate(context, fields)
    catalog = newCatalog(context)
    catalog.offline_entries, catalog.on_device_generation = { generation = 1 }, 2
    catalog.detailMode = function(self) return self.current_context.kind == "detail" end
    catalog.isBulkSelectionActive = function(self) return self.selecting == true end
    for key, value in pairs(fields or {}) do catalog[key] = value end
    return catalog:offlineListOutOfDate()
end
local here = { kind = "books", answered_here = true }
connected = false
assertEqual(outOfDate(here), true, "a list made from other files than there are now is made again")
assertEqual(outOfDate(here, { on_device_generation = 1 }), false, "one made from the same files is not")
assertEqual(outOfDate({ kind = "books" }), false, "nor one from the server")
assertEqual(outOfDate({ kind = "dashboard", answered_here = true }), false, "nor Home")
assertEqual(outOfDate({ kind = "detail", answered_here = true }), false, "nor a book's page")
assertEqual(outOfDate(here, { selecting = true }), false, "nor one the reader is choosing books in")
assertEqual(outOfDate({ kind = "books", answered_here = true, list_sheet = {} }), false, "nor one under a sheet")
connected = true
assertEqual(outOfDate(here), false, "and with a connection nobody asked for the server's")

-- ------------------------------------------------- Home's Offline button

local Board = require("bookorbit_catalog_board")
local regions = 0
local home = {
    boardHeader = Board.boardHeader,
    boardRegion = function(_, build, action)
        regions = regions + 1
        return { text = build().text, region = action.kind, getSize = function() return { w = 10, h = 10 } end }
    end,
}
local function buttonOf(header)
    if header.text == "Offline" then return header end
    for _, child in ipairs(header.children or {}) do
        local found = child and buttonOf(child)
        if found then return found end
    end
end
local function header(online) return home:boardHeader({ online = online, clock = "12:00", date_long = "Today", greeting = "Hello" }, 900, "normal", "Home") end
assertEqual(tostring((buttonOf(header(true)))) .. regions .. tostring(home._board_connect), "nil0nil", "with the server there Home has none")
local button = buttonOf(header(false))
assertEqual(button.region, "connect", "without, it is something of its own, which the cursor keys reach")
assertEqual(home._board_connect, button, "and Home knows it")
assertEqual(buttonOf(header(false)), button, "a header drawn again for the clock keeps it, with the cursor on it")
assertEqual(regions, 1, "rather than making another")
home._board_connect, home.board_snapshotting = nil, true
assertEqual(tostring(buttonOf(header(false)).region) .. tostring(home._board_connect), "nilnil", "one in a picture of a layout is only drawn")

print("bookorbit_offline_return_test.lua: ok")
