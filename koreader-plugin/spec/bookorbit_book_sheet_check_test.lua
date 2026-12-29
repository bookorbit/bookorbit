-- "This book" opened without a connection could not ask for BookOrbit's
-- position: it said "Not checked yet" with nothing to press (#2627). Opening it
-- still leaves Wi-Fi alone; Check now turns it on and asks.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

package.loaded["gettext"] = setmetatable({
    ngettext = function(one, many, n) return n == 1 and one or many end,
}, { __call = function(_, text) return text end })
package.loaded["ffi/util"] = {
    template = function(text, ...)
        local values = { ... }
        return (text:gsub("%%(%d)", function(index) return tostring(values[tonumber(index)]) end))
    end,
}
package.loaded["ui/widget/imagewidget"] = {}
package.loaded["ui/geometry"] = { new = function(_, o) return o end }
package.loaded["bookorbit_device_names"] = { label = function(device) return device end }
package.loaded["bookorbit_state_manager"] = { getBook = function() return { bookId = 7 } end }
package.loaded["bookorbit_board_metrics"] = { INK = {}, px = function(value) return value end, layoutW = function() return 600 end }

local connected
package.loaded["ui/network/manager"] = { isConnected = function() return connected end }
package.loaded["ui/uimanager"] = { show = function() end, nextTick = function(_, callback) callback() end }

-- The connection somebody asked for, until it is made or refused.
local wifi
package.loaded["bookorbit_wifi_session"] = {
    runWhenConnected = function(callback, opts)
        if connected then return callback() end
        wifi.asked = wifi.asked + 1
        wifi.manual = opts and opts.manual
        table.insert(wifi.waiting, callback)
    end,
}
local function connect()
    connected = true
    local waiting = wifi.waiting
    wifi.waiting = {}
    for _, callback in ipairs(waiting) do callback() end
end

local function node(o)
    o.getSize = function() return { w = 10, h = 10 } end
    return o
end
local function holds(_, children) return node{ children = children } end
package.loaded["bookorbit_board_ui"] = {
    text = function(value) return node{ text = value } end,
    vstack = holds, hstack = holds,
    space = function() return node{} end, icon = function() return node{} end, rect = function() return node{} end,
    cover = function() return node{} end,
    box = function(_, child) return node{ children = { child } } end,
    overlay = function(_, _, layers)
        local children = {}
        for _, layer in ipairs(layers) do table.insert(children, layer.widget) end
        return node{ children = children }
    end,
}
package.loaded["bookorbit_menu_ui"] = {
    mx = function() return 20 end, hair = function() return 1 end, tapInset = function() return 10 end,
    ago = function() return nil end,
    card = function(_, children) return node{ children = children } end,
    row = function(_, o) return node{ text = o.label, action = o.action } end,
    pill = function(label, o) return node{ text = label, action = o.action } end,
    chip = function(label) return node{ text = label } end,
    iconButton = function() return node{} end, divider = function() return node{} end,
}
package.loaded["bookorbit_menu_page"] = {
    new = function(_, page)
        function page:refresh()
            self.redraws = (self.redraws or 0) + 1
            self.tree = self.build(self, 600, 800)
        end
        function page:close() self.closed = true; self.on_close(self) end
        page.tree = page.build(page, 600, 800)
        return page
    end,
}

local BookSheet = require("bookorbit_book_sheet")

local function find(at, text)
    if at.text == text then return at end
    for _, child in ipairs(at.children or {}) do
        local found = child and find(child, text)
        if found then return found end
    end
end
-- What the BookOrbit row says of a position it does not have, or nil.
local function says(page)
    local out = {}
    for _, text in ipairs({ "Not checked yet", "Checking…", "No position yet", "Could not check" }) do
        if find(page.tree, text) then table.insert(out, text) end
    end
    return out[1] and table.concat(out, "|") or nil
end
local function press(page, label)
    local button = assert(find(page.tree, label), label .. " is not on the sheet")
    page.on_action(page, button.action)
end

local fetches, syncs, sync_done
local function newPlugin(digest)
    connected, wifi, fetches, syncs, sync_done = false, { asked = 0, waiting = {} }, {}, 0, nil
    return {
        ui = { document = {}, doc_props = { display_title = "Dune" } },
        settings = {},
        getDocumentDigest = function() return digest end,
        getLastPercent = function() return 0.2 end,
        remoteProgressIsNewer = function() return true end,
        syncErrorLabel = function(_, err) return err end,
        onBookOrbitSyncBook = function(_, opts) syncs, sync_done = syncs + 1, opts.on_done end,
        fetchRemoteProgress = function(self, asked_for, on_done)
            table.insert(fetches, function(position)
                if position and position.percentage then
                    self.last_remote_progress = { digest = asked_for, percentage = position.percentage }
                end
                on_done(position ~= nil)
            end)
        end,
    }
end
local function answer(position)
    local respond = table.remove(fetches, 1)
    respond(position)
end

-- Without a connection.
local page = BookSheet.open(newPlugin("digest"))
assertEqual(says(page), "Not checked yet", "opening offline says what it knows")
assertEqual(wifi.asked + #fetches, 0, "and leaves Wi-Fi alone")
press(page, "Check now")
assertEqual(wifi.asked, 1, "the button asks for a connection")
assertEqual(wifi.manual, true, "as something the reader started")
assertEqual(says(page), "Not checked yet", "nothing is being checked while Wi-Fi is asked for: it may be refused")
press(page, "Check now")
connect()
assertEqual(#fetches, 1, "pressing twice asks BookOrbit once")
assertEqual(says(page), "Checking…", "the sheet says it is asking")
assertEqual(find(page.tree, "Check now"), nil, "with nothing left to press")
answer({ percentage = 0.47 })
assertEqual(says(page), nil, "the position takes the place of the words")
assert(find(page.tree, "47%"), "the position is shown")
assert(find(page.tree, "Jump to 47%"), "and can be followed")

-- BookOrbit has none, or did not answer.
page = BookSheet.open(newPlugin("digest"))
press(page, "Check now")
connect()
answer({})
assertEqual(says(page), "No position yet", "an empty answer is an answer")
assertEqual(find(page.tree, "Check now"), nil, "there is nothing more to ask")

page = BookSheet.open(newPlugin("digest"))
press(page, "Check now")
connect()
answer(nil)
assertEqual(says(page), "Could not check", "no answer is not the same as no position")
press(page, "Check now")
answer({ percentage = 0.3 })
assert(find(page.tree, "30%"), "and it can be asked again")

-- With a connection the sheet asks by itself, as before.
local plugin = newPlugin("digest")
connected = true
page = BookSheet.open(plugin)
assertEqual(says(page), "Checking…", "opening online asks at once")
assertEqual(#fetches, 1, "once")
answer(nil)
assertEqual(says(page), "Could not check", "a failure there is not taken for an answer either")

-- A connection that comes up while the sheet is open asks nothing by itself.
page = BookSheet.open(newPlugin("digest"))
connected = true
page:refreshProgress()
assertEqual(says(page), "Not checked yet", "nothing is being checked, so the sheet does not say so")
press(page, "Check now")
assertEqual(wifi.asked .. #fetches, "01", "the button then asks straight away")

-- Closed before Wi-Fi came up, or before the answer.
page = BookSheet.open(newPlugin("digest"))
press(page, "Check now")
page:close()
connect()
assertEqual(#fetches, 0, "a closed sheet asks for nothing")
page = BookSheet.open(newPlugin("digest"))
press(page, "Check now")
connect()
page:close()
local redraws = page.redraws
answer({ percentage = 0.5 })
assertEqual(page.redraws, redraws, "and is not drawn again")

-- Sync now turns Wi-Fi on first. Nobody says when that is refused, and the
-- sheet said "Syncing…" until it was opened again.
page = BookSheet.open(newPlugin("digest"))
press(page, "Sync now")
assertEqual(wifi.asked, 1, "it asks for a connection")
assertEqual(wifi.manual, true, "as something the reader started")
assertEqual(syncs, 0, "nothing syncs before there is one")
assertEqual(find(page.tree, "Syncing…"), nil, "and the sheet does not say so")
press(page, "Sync now")
connect()
assertEqual(syncs, 1, "pressing twice syncs once")
assert(find(page.tree, "Syncing…"), "the button follows the sync")

-- A sheet closed meanwhile still gets its book synced.
page = BookSheet.open(newPlugin("digest"))
press(page, "Sync now")
page:close()
redraws = page.redraws
connect()
assertEqual(syncs, 1, "the sync was asked for")
assertEqual(page.redraws, redraws, "but the closed sheet is not drawn again")

-- Once through, it asks for the position too.
page = BookSheet.open(newPlugin("digest"))
press(page, "Sync now")
connect()
sync_done()
assertEqual(says(page), "Checking…", "it asks once the sync is through")
answer({ percentage = 0.6 })
assert(find(page.tree, "60%"), "and shows it")
page = BookSheet.open(newPlugin("digest"))
press(page, "Sync now")
connect()
sync_done("network")
assert(find(page.tree, "Check now"), "after a failed sync it can still be asked for")

page = BookSheet.open(newPlugin(nil))
assertEqual(find(page.tree, "Check now"), nil, "a book that cannot be identified has nothing to ask about")

print("bookorbit_book_sheet_check_test.lua: ok")
