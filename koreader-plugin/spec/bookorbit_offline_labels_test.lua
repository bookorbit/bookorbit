-- What a tile and a header say when the device cannot know, or has no room for,
-- all of it: a Home tile with no number, and the shorter line under "Search".

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path

package.loaded["gettext"] = setmetatable({
    ngettext = function(one, many, n) return n == 1 and one or many end,
}, { __call = function(_, text) return text end })
package.loaded["datetime"] = {}
package.loaded["ffi/util"] = { template = function(text) return text end }
package.loaded["ffi/blitbuffer"] = setmetatable({}, { __index = function() return 0 end })
package.loaded["device"] = { screen = { getWidth = function() return 600 end, getHeight = function() return 800 end } }
package.loaded["datastorage"] = { getSettingsDir = function() return "/nonexistent" end }
package.loaded["libs/libkoreader-lfs"] = { attributes = function() return nil end }
local Class = {}
function Class:extend(o) o.__index = o; return setmetatable(o, { __index = self }) end
function Class:new(o)
    o = setmetatable(o or {}, { __index = self })
    if o.init then o:init() end
    return o
end
function Class:getSize() return self[1]:getSize() end
for _, name in ipairs({ "ui/geometry", "ui/gesturerange", "ui/renderimage", "ui/widget/iconwidget", "ui/widget/widget",
    "ui/widget/container/inputcontainer", "ui/widget/container/widgetcontainer" }) do
    package.loaded[name] = Class
end
package.loaded["util"] = {}
package.loaded["bookorbit_catalog_widgets"] = { focusable = function(widget) return widget end }
package.loaded["bookorbit_list_data"] = {}
package.loaded["bookorbit_menu_ui"] = {}
package.loaded["bookorbit_board_store"] = {}
package.loaded["bookorbit_board_data"] = {}
package.loaded["bookorbit_board_metrics"] = {
    INK = {}, px = function(value) return value end,
    lh1 = function(value) return value end, lh = function(value) return value end,
    get = function() return { dp = 1 } end,
}

local CHAR_W = 8
local function node(value, children, w)
    return { text = value, children = children, getSize = function() return { w = w or #(value or "") * CHAR_W, h = 10 } end }
end
local function joined(parts)
    local out = {}
    for _, part in ipairs(parts) do table.insert(out, part.t) end
    return table.concat(out)
end
local function holds(_, children) return node(nil, children) end
package.loaded["bookorbit_board_ui"] = {
    text = function(value) return node(value) end,
    runs = function(parts) return node(joined(parts)) end,
    textWidth = function(value) return #value * CHAR_W end,
    icon = function() return node(nil, nil, 14) end,
    vstack = holds, hstack = holds,
    flex = function() return node() end,
    space = function(w) return node(nil, nil, w) end,
    pick = function(variants) return variants[1]() end,
    statusCluster = function(o) return o.connect and o.connect(node("Offline")) or node("clock") end,
    overlay = function(_, _, layers)
        local children = {}
        for _, layer in ipairs(layers) do table.insert(children, layer.widget) end
        return node(nil, children)
    end,
    hit = function(child) return child end,
}

local function says(widget)
    local out = {}
    local function visit(at)
        if at.text then table.insert(out, at.text) end
        for _, child in ipairs(at.children or at) do
            if child then visit(child) end
        end
    end
    visit(widget)
    return table.concat(out, "|")
end
local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

local Widgets = require("bookorbit_board_widgets")
local function tile(link, online, count)
    return says(Widgets.W.link({ d = { online = online, counts = { [link] = count }, names = {}, shelves = {} } }, 140, 110, { link = link }))
end
assertEqual(tile("authors", false, nil), "Authors", "offline a number that was never fetched is not said")
assertEqual(tile("authors", false, 44), "Authors|44  authors", "a saved one is")
assertEqual(tile("authors", true, nil), "Authors|0  authors", "online the tile is as it always was")

local ListView = require("bookorbit_list_view")
local LONG, SHORT = "5 results for “harry” on this device", "5 results on this device"
local function header(w, short)
    return says(ListView.header(w, { title = "Search", sub = LONG, sub_short = short, connect = true }))
end
assertEqual(header(900, SHORT):find(LONG, 1, true) ~= nil, true, "a wide header has room for the whole line")
assertEqual(header(360, SHORT):find(SHORT, 1, true) ~= nil, true, "a narrow one says the shorter line")
assertEqual(header(360, SHORT):find(LONG, 1, true), nil, "and not a cut one")
assertEqual(header(360, nil):find(LONG, 1, true) ~= nil, true, "a line without a shorter form stays")

print("bookorbit_offline_labels_test.lua: ok")
