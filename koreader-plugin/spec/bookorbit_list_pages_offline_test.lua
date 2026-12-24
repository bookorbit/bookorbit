-- The Shelves page and an author's page without a connection: only shelves with
-- a book on this device, the rest counted at the end, and nothing offered that
-- needs the server. With one, both pages are as they always were.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;koreader-plugin/spec/?.lua;" .. package.path

package.loaded["gettext"] = setmetatable({
    ngettext = function(one, many, n) return n == 1 and one or many end,
}, { __call = function(_, text) return text end })
package.loaded["ffi/util"] = {
    template = function(text, ...)
        local values = { ... }
        return (text:gsub("%%(%d+)", function(index) return tostring(values[tonumber(index)]) end))
    end,
}
package.loaded["document/documentregistry"] = { hasProvider = function() return true end }
package.loaded["util"] = { fixUtf8 = function(value) return value end }
package.loaded["datetime"] = {}
package.loaded["ui/network/manager"] = { isConnected = function() return false end }
package.loaded["bookorbit_stats_reader"] = {}
package.loaded["datastorage"] = { getSettingsDir = function() return "/nonexistent" end }
package.loaded["libs/libkoreader-lfs"] = { attributes = function() return nil end }
package.loaded["ffi/blitbuffer"] = setmetatable({}, { __index = function() return 0 end })
package.loaded["ui/font"] = { getFace = function() return {} end }
G_reader_settings = { isTrue = function() return false end }

local screen = { w = 1264, h = 1680, dpi = 300 }
package.loaded["device"] = {
    hasFrontlight = function() return false end,
    screen = {
        getWidth = function() return screen.w end,
        getHeight = function() return screen.h end,
        getDPI = function() return screen.dpi end,
        scaleBySize = function(_, value) return math.ceil(value * math.min(screen.w, screen.h) / 600) end,
    },
}

local BoardMetrics = require("bookorbit_board_metrics")
local px, lh1 = BoardMetrics.px, BoardMetrics.lh1

-- The kit, reduced to what a page says and how tall it says it is.
local function node(fields)
    fields.getSize = function(self) return { w = self.w or 10, h = self.h or 0 } end
    return fields
end
local function stack(sum)
    return function(o, children)
        local h = 0
        for _, child in ipairs(children) do
            local size = child and child:getSize().h or 0
            h = sum and h + size or math.max(h, size)
        end
        return node({ w = o.w, h = o.h or h, children = children })
    end
end
local blank = function() return node({}) end
package.loaded["bookorbit_board_ui"] = {
    text = function(value, o) return node({ text = value, w = o.w, h = lh1(o.s) * (o.lines or 1) }) end,
    fitSize = function(_, o) return o.s end,
    vstack = stack(true), hstack = stack(false),
    flex = blank, icon = blank, runs = blank,
    space = function(w, h) return node({ w = w, h = h }) end,
}
package.loaded["bookorbit_menu_ui"] = {
    line = function() return 1 end,
    card = function(w, children) return node({ w = w, h = children[1]:getSize().h, children = children }) end,
}
package.loaded["bookorbit_text_pages"] = { linesNeeded = function() return 3 end }
local width_dp = 640
package.loaded["bookorbit_list_view"] = {
    ROW = 62,
    screenW = function() return width_dp end,
    frame = function(w, h) return { w = w - px(40), content_h = h - px(180) } end,
    region = function(child, action) return node({ w = child.w, h = child:getSize().h, action = action, children = { child } }) end,
    rule = function(w) return node({ w = w, h = 1 }) end,
    pill = function(label) return node({ text = label, w = px(120), h = px(34) }) end,
    photo = function() return nil end,
    viewToggle = blank,
    sectionHead = function(w, o) return node({ w = w, h = px(36), text = o.label, count = o.count, children = {} }) end,
    shelfRow = function(w, h, shelf) return node({ w = w, h = h, text = shelf.name }) end,
    bookRow = function(w, h, book) return node({ w = w, h = h, text = book.title }) end,
}

local Pages = require("bookorbit_list_pages")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

local function texts(widget, out)
    out = out or {}
    if widget.text then table.insert(out, widget.text .. (widget.count and " " .. widget.count or "")) end
    for _, child in ipairs(widget.children or {}) do
        if child then texts(child, out) end
    end
    return out
end
local function says(widget) return table.concat(texts(widget), "|") end
local function offers(widget, kind)
    if widget.action and widget.action.kind == kind then return true end
    for _, child in ipairs(widget.children or {}) do
        if child and offers(child, kind) then return true end
    end
    return false
end

-- --------------------------------------------------------------- shelves

local function shelves(section, n)
    local out = {}
    for i = 1, n do out[i] = { section = section, id = i, name = section .. i } end
    return out
end
local f = package.loaded["bookorbit_list_view"].frame(screen.w, screen.h)

local model = { offline = true, libraries = shelves("library", 2), collections = {}, scopes = shelves("scope", 1), empty_shelves = 4 }
local layout = Pages.shelvesLayout(model, f)
assertEqual(#layout.groups, 2, "offline a group with nothing here is left out")
assertEqual(layout.groups[1][1] .. layout.groups[2][1], "LibrariesSmartScopes", "the others stay in order")
assertEqual(layout.row_h, px(68), "rows keep their offline height")
assertEqual(layout.note_h, px(48), "with room for a line about the rest")
local NOTE = "4 more shelves have no books on this device"
assertEqual(says(Pages.shelvesBody(model, f)), "Libraries 2|library1|library2|SmartScopes 1|scope1|" .. NOTE, "which says how many there are")
model.empty_shelves = 1
assertEqual(texts(Pages.shelvesBody(model, f))[6], "1 more shelf has no books on this device", "or that there is one")
model.empty_shelves = 0
assertEqual(Pages.shelvesLayout(model, f).note_h, 0, "with every shelf here no room is taken")
assertEqual(says(Pages.shelvesBody(model, f)), "Libraries 2|library1|library2|SmartScopes 1|scope1", "and nothing is said")

-- Over several pages: the line closes the last one, and no page is too tall.
model = { offline = true, libraries = shelves("library", 3), collections = shelves("collection", 40), scopes = {}, empty_shelves = 4 }
layout = Pages.shelvesLayout(model, f)
assertEqual(#layout.pages > 1, true, "many shelves run over several pages")
for page = 1, #layout.pages do
    model.local_page = page
    local body = Pages.shelvesBody(model, f)
    assertEqual(says(body):find(NOTE, 1, true) ~= nil, page == #layout.pages, "the line stands on the last page alone (" .. page .. ")")
    assertEqual(body:getSize().h <= f.content_h, true, "page " .. page .. " fits the screen")
end
model.local_page = 99
assertEqual(says(Pages.shelvesBody(model, f)):find(NOTE, 1, true) ~= nil, true, "a page past the end is the last one")

-- Wide: the first group left, the others right, whichever they are.
width_dp = 900
model = { offline = true, libraries = {}, collections = shelves("collection", 2), scopes = shelves("scope", 2), empty_shelves = 1 }
layout = Pages.shelvesLayout(model, f)
assertEqual(layout.groups[layout.pages[1][1][1].section][1], "Collections", "a wide page starts with the first group there is")
assertEqual(layout.groups[layout.pages[1][2][1].section][1], "SmartScopes", "and sets the next beside it")
width_dp = 640
model = { offline = true, libraries = {}, collections = {}, scopes = {}, empty_shelves = 5 }
assertEqual(says(Pages.shelvesBody(model, f)), "5 more shelves have no books on this device", "without any shelf the line is all there is")

-- Online nothing is left out, counted or moved.
model = { libraries = shelves("library", 2), collections = {}, scopes = shelves("scope", 1) }
layout = Pages.shelvesLayout(model, f)
assertEqual(#layout.groups .. "/" .. layout.note_h, "3/0", "online every group has its place")
assertEqual(layout.row_h, px(72), "at the usual row height")
assertEqual(says(Pages.shelvesBody(model, f)), "Libraries 2|library1|library2|Collections 0|SmartScopes 1|scope1", "an empty one with its heading")
width_dp = 900
layout = Pages.shelvesLayout(model, f)
assertEqual(#layout.pages[1][1] .. "/" .. #layout.pages[1][2], "1/2", "and a wide page has libraries left, the others right")
width_dp = 640

-- ------------------------------------------------------- an author's page

local function authorPage(offline, description)
    local books = { { id = 1, title = "Dune" }, { id = 2, title = "Dune Messiah" } }
    return {
        offline = offline, view = "list", screen_w = screen.w, screen_h = screen.h, local_page = 1,
        author = { name = "Frank Herbert", count = 2, on_device = 2, description = description },
        groups = { { key = "Dune", books = books } },
        action = function() return { kind = "open-book" } end,
    }
end
local function cardHeight(m) return Pages.authorLayout(m, f).geo.card_fixed end

local BIO = "An American writer."
for _, orientation in ipairs({ "portrait", "landscape" }) do
    if orientation == "landscape" then
        screen.w, screen.h = screen.h, screen.w
        BoardMetrics.refresh()
        f = package.loaded["bookorbit_list_view"].frame(screen.w, screen.h)
        assertEqual(Pages.authorLayout(authorPage(true), f).geo.side, true, "in landscape the card stands beside the books")
    end
    local online = Pages.authorBody(authorPage(false, BIO), f)
    assertEqual(tostring(offers(online, "download-all")) .. tostring(offers(online, "full-bio")), "truetrue", orientation .. ": online both buttons are there")
    assertEqual(offers(Pages.authorBody(authorPage(false), f), "download-all"), true, orientation .. ": the download without a bio too")
    local offline = Pages.authorBody(authorPage(true, BIO), f)
    assertEqual(tostring(offers(offline, "download-all")) .. tostring(offers(offline, "full-bio")), "falsetrue", orientation .. ": offline only the bio is offered")
    assertEqual(says(offline):find("Dune Messiah", 1, true) ~= nil, true, orientation .. ": with the books that are here")
    offline = Pages.authorBody(authorPage(true), f)
    assertEqual(tostring(offers(offline, "download-all")) .. tostring(offers(offline, "full-bio")), "falsefalse", orientation .. ": and without one, nothing")
    assertEqual(cardHeight(authorPage(true, BIO)), cardHeight(authorPage(false, BIO)), orientation .. ": a bio keeps the button row")
    assertEqual(cardHeight(authorPage(false)) - cardHeight(authorPage(true)), px(12) + px(34), orientation .. ": no room is kept for a row without buttons")
end

print("bookorbit_list_pages_offline_test.lua: ok")
