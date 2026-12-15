-- The sort and direction a user picks for a list of books are remembered, and
-- the library, libraries, collections and SmartScopes open in them after a
-- restart. Continue reading, a series and an author's books keep their own
-- order, and a profile that never picked a sort keeps opening A-Z.
--
-- This drives the real catalog class (entry points, sort sheet, query builder)
-- with KOReader's widgets stubbed, because the bug lived in the wiring between
-- them: the entry points named a sort, so the saved one never reached a request.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path

local function universal()
    local stub = {}
    return setmetatable(stub, {
        __index = function(self) return self end,
        __call = function(self) return self end,
    })
end

local Menu = {}
function Menu:extend(spec)
    spec = spec or {}
    spec.__index = spec
    return setmetatable(spec, { __index = self })
end
package.loaded["ui/widget/menu"] = Menu
package.loaded["ui/widget/iconbutton"] = Menu
package.loaded["gettext"] = function(text) return text end
package.loaded["ffi/util"] = {
    template = function(text, ...)
        local values = { ... }
        return (text:gsub("%%(%d+)", function(index) return tostring(values[tonumber(index)]) end))
    end,
}
package.loaded["document/documentregistry"] = { hasProvider = function() return true end }
package.loaded["util"] = setmetatable({ fixUtf8 = function(value) return value end }, { __index = function() return function() end end })
package.loaded["ui/network/manager"] = { isConnected = function() return true end }
G_defaults = { readSetting = function() return 20 end }
G_reader_settings = { flush = function() end, readSetting = function() end, isTrue = function() return false end }
-- Every other KOReader module is a stand-in; the plugin's own modules load for real.
table.insert(package.loaders or package.searchers, function() return function() return universal() end end)

local Catalog = require("bookorbit_catalog")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

local function copy(value)
    if type(value) ~= "table" then return value end
    local out = {}
    for key, item in pairs(value) do out[key] = copy(item) end
    return out
end

local requests, flushes = {}, 0

-- A catalog as KOReader builds one for a profile. Only what is persisted
-- survives between instances, so a restart is a new instance over a copy of the
-- saved settings.
local function openCatalog(settings)
    local catalog = setmetatable({
        settings = settings,
        save_settings = function() flushes = flushes + 1 end,
        stack = {},
        client = {
            catalogBooks = function(_, query)
                table.insert(requests, copy(query))
                return { items = {}, total = 0, page = 1, size = 20 }
            end,
            catalogRoot = function()
                return { sections = { { section = "all-books", title = "All books" } } }
            end,
        },
    }, { __index = Catalog })
    function catalog:fetch(_, fn) return fn() end
    function catalog:runConnected(fn) return fn() end
    function catalog:listEnsureCapabilities() end
    function catalog:listBookPageSize() return 20 end
    function catalog:listSavePage() end
    function catalog:listFetchCompleteSeries(_, body) return body end
    function catalog:prefetchNextPage() end
    function catalog:updateItems() end
    function catalog:refreshOnDevice() return true end
    function catalog:showBookPage(_, query, title)
        self.current_context = { kind = "books", title = title, params = query }
    end
    return catalog
end

local function lastRequest() return requests[#requests] end

local function sent(label, sort, order)
    local query = lastRequest()
    assertEqual(query.sort, sort, label .. ": sort")
    assertEqual(query.order, order, label .. ": direction")
end

local function openHero(catalog)
    local hero = catalog:boardItemAction({ type = "hero" }, { continue_reading = {} })
    catalog:loadBooks(hero.params, hero.title)
end

local function openLegacyAllBooks(catalog)
    for _i, item in ipairs(catalog:rootItems()) do
        if item.text == "All books" then catalog:loadBooks(item.params, item.text) end
    end
end

local SHELVES = { "libraries", "collections", "smart-scopes" }

local function openShelves(catalog, label, sort, order)
    for _i, section in ipairs(SHELVES) do
        catalog:loadBooks(catalog:paramsForEntry(section, { id = "7" }), "Shelf")
        sent(label .. ": " .. section, sort, order)
    end
end

-- Opens a list's sort sheet, stages a pick and applies it.
local function pick(catalog, staged)
    catalog:listOpenSheet("sort")
    for key, value in pairs(staged) do catalog.current_context.list_sheet.staged[key] = value end
    catalog:listApplySheet()
end

-- A profile that never picked a sort holds only the legacy shipped default,
-- which every profile stores and which must not change what opens.
local profile = { catalog_sort = "recently_added" }
local catalog = openCatalog(profile)

catalog:boardOpenLink("library")
sent("an untouched profile: the library link", "title", "asc")
openHero(catalog)
sent("an untouched profile: the hero fallback", "title", "asc")
openLegacyAllBooks(catalog)
sent("an untouched profile: the legacy All books row", "title", "asc")
openShelves(catalog, "an untouched profile", "title", "asc")
assertEqual(profile.catalog_book_sort, nil, "opening lists never writes the preference")

-- Pick Added, Oldest in the library's sort sheet.
catalog:boardOpenLink("library")
local before = flushes
pick(catalog, { sort = "recently_added", order = "asc" })
sent("the sheet applies the pick", "recently_added", "asc")
assertEqual(flushes, before + 1, "the pick is written to the profile")
assertEqual(profile.catalog_book_sort.sort, "recently_added", "the sort is remembered")
assertEqual(profile.catalog_book_sort.order, "asc", "the direction is remembered")

-- Restart KOReader.
catalog = openCatalog(copy(profile))
catalog:boardOpenLink("library")
sent("after a restart: the library link", "recently_added", "asc")
openHero(catalog)
sent("after a restart: the hero fallback", "recently_added", "asc")
openLegacyAllBooks(catalog)
sent("after a restart: the legacy All books row", "recently_added", "asc")
openShelves(catalog, "after a restart", "recently_added", "asc")

-- Every sort and direction the sheet offers comes back as picked.
local PICKS = {
    { "recently_added", "desc" }, { "recently_added", "asc" }, { "author", "asc" }, { "author", "desc" },
    { "series", "asc" }, { "series", "desc" }, { "recently_read", "desc" }, { "recently_read", "asc" },
    { "title", "desc" },
}
for _i, choice in ipairs(PICKS) do
    local saved = {}
    local session = openCatalog(saved)
    session:boardOpenLink("library")
    pick(session, { sort = choice[1], order = choice[2] })
    local reopened = openCatalog(copy(saved))
    reopened:boardOpenLink("library")
    sent(choice[1] .. " " .. choice[2] .. " survives a restart", choice[1], choice[2])
end

-- Sorts that have their own place keep it, whatever was picked for the
-- library, and a saved direction never leaks into an explicit sort.
profile = { catalog_book_sort = { sort = "recently_added", order = "asc" } }
catalog = openCatalog(profile)
catalog:loadBooks(catalog:paramsForEntry("series", { seriesId = 42, id = "series:42" }), "A series")
sent("a series keeps series order", "series", "asc")
catalog:loadBooks(catalog:paramsForEntry("authors", { id = "Le Guin" }), "An author")
sent("an author's books keep A-Z", "title", "asc")
catalog:loadBooks({ sort = "recently_read", readStatus = "reading" }, "Continue reading")
sent("Continue reading keeps last read, newest first", "recently_read", "desc")
catalog:loadBooks({ sort = "recently_added" }, "Recently added")
sent("a list that names a sort ignores the saved direction", "recently_added", "desc")

-- Only a plain book list sets the preference. Reordering Continue reading or a
-- series applies to that list and leaves the library's pick alone.
profile = { catalog_book_sort = { sort = "author", order = "asc" } }
catalog = openCatalog(profile)
catalog:loadBooks({ sort = "recently_read", readStatus = "reading" }, "Continue reading")
before = flushes
pick(catalog, { order = "asc" })
sent("Continue reading reorders itself", "recently_read", "asc")
assertEqual(flushes, before, "Continue reading writes nothing")
assertEqual(profile.catalog_book_sort.sort, "author", "Continue reading leaves the sort")
assertEqual(profile.catalog_book_sort.order, "asc", "Continue reading leaves the direction")

catalog:loadBooks({ seriesId = 42, sort = "series" }, "A series")
before = flushes
pick(catalog, { sort = "title", order = "desc" })
sent("a series reorders itself", "title", "desc")
assertEqual(flushes, before, "a series writes nothing")
assertEqual(profile.catalog_book_sort.sort, "author", "a series leaves the sort")

catalog:loadBooks({ sort = "title" }, "A series")
catalog.current_context.params.seriesId = 42
before = flushes
catalog:reverseOrder()
assertEqual(flushes, before, "reversing a series writes nothing")

-- A filter change alone is not a sort pick.
profile = {}
catalog = openCatalog(profile)
catalog:boardOpenLink("library")
before = flushes
pick(catalog, { readStatus = "unread" })
assertEqual(lastRequest().readStatus, "unread", "the filter is applied")
assertEqual(flushes, before, "a filter change writes nothing")
assertEqual(profile.catalog_book_sort, nil, "a filter change leaves the preference unset")

-- A sheet applied with the list's own sort and direction changes nothing, even
-- though the list always carries an explicit direction.
profile = { catalog_book_sort = { sort = "recently_added", order = "desc" } }
catalog = openCatalog(profile)
catalog:boardOpenLink("library")
before = flushes
pick(catalog, {})
assertEqual(flushes, before, "an unchanged sheet writes nothing")

-- The legacy reverse action keeps the pair together.
profile = { catalog_book_sort = { sort = "recently_added", order = "desc" } }
catalog = openCatalog(profile)
catalog:boardOpenLink("library")
catalog:reverseOrder()
sent("reverse flips the list", "recently_added", "asc")
assertEqual(profile.catalog_book_sort.sort, "recently_added", "reverse keeps the sort")
assertEqual(profile.catalog_book_sort.order, "asc", "reverse remembers the direction")

-- Settings that cannot be trusted fall back rather than breaking the library.
local FALLBACKS = {
    { "a string", "title", "title", "asc" },
    { "an unknown sort", { sort = "bogus", order = "asc" }, "title", "asc" },
    { "a series-only sort", { sort = "published", order = "desc" }, "title", "asc" },
    { "a missing sort", { order = "desc" }, "title", "asc" },
    { "an unknown direction", { sort = "recently_added", order = "sideways" }, "recently_added", "desc" },
    { "a missing direction", { sort = "author" }, "author", "asc" },
}
for _i, case in ipairs(FALLBACKS) do
    catalog = openCatalog({ catalog_book_sort = case[2] })
    catalog:boardOpenLink("library")
    sent(case[1], case[3], case[4])
end

-- A shelf added from a list keeps an explicit sort of its own: its books do not
-- reorder when the preference changes.
local function addShelf(source)
    local shelf_catalog = openCatalog({ catalog_book_sort = { sort = "recently_added", order = "asc" } })
    local items = {}
    shelf_catalog.board_edit = { pages = { { items = items } } }
    function shelf_catalog:onReturn() end
    function shelf_catalog:dashboardMode() return true end
    function shelf_catalog:boardGeometry() return { cols = 4 } end
    function shelf_catalog:boardPage() return 1 end
    function shelf_catalog:boardPageFits() return true end
    function shelf_catalog:boardRefreshIfMissing() end
    shelf_catalog:boardAddPickedShelf(source)
    return items[1].props.params
end
local added = addShelf({ type = "collections", sourceName = "Fantasy", params = catalog:paramsForEntry("collections", { id = "3" }) })
assertEqual(added.collectionId, 3, "a picked collection keeps its selector")
assertEqual(added.sort, "title", "a picked collection keeps A-Z")
assertEqual(added.order, nil, "a picked collection carries no saved direction")
added = addShelf({ type = "series", sourceName = "Earthsea", params = catalog:paramsForEntry("series", { seriesId = 42, id = "series:42" }) })
assertEqual(added.sort, "series", "a picked series keeps series order")
added = addShelf({ type = "authors", sourceName = "Le Guin", params = { author = "Le Guin", sort = "author" } })
assertEqual(added.sort, "author", "a sort the pick names is kept")

print("bookorbit_catalog_sort_preference_test.lua: ok")
