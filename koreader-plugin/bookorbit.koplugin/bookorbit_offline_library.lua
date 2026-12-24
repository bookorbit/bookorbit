--[[--
The library as this device can show it without a connection: the books on it,
answered in the shapes the server answers with, so the list pages draw them
without knowing the difference.

Pure functions over the entries the device kept (a KoreaderCatalogDeviceBook
each). The order, the filters and the grouping follow the server's, by the sort
keys it sent along, so a list does not reshuffle when the connection drops.
]]

local ListData = require("bookorbit_list_data")

local OfflineLibrary = {}

local PREVIEW_LIMIT = 3
local SERIES_AUTHOR_LIMIT = 2

-- The server's read filters, which are not ListData.stateOf: a paused book
-- counts as being read and an abandoned one as done with.
local BUCKET = {
    reading = "reading", rereading = "reading", on_hold = "reading",
    read = "finished", skimmed = "finished", abandoned = "finished",
}

function OfflineLibrary.bucketOf(entry)
    return BUCKET[entry.readStatus] or "unread"
end

local function trim(value)
    if type(value) ~= "string" then return nil end
    value = value:match("^%s*(.-)%s*$")
    return value ~= "" and value or nil
end

-- ---------------------------------------------------------------- text keys
local PLAIN = {
    a = "àáâãäåāăą", c = "çćĉċč", d = "ďđð", e = "èéêëēĕėęě", g = "ĝğġģ", h = "ĥħ", i = "ìíîïĩīĭįı",
    j = "ĵ", k = "ķ", l = "ĺļľŀł", n = "ñńņňŉ", o = "òóôõöøōŏő", r = "ŕŗř", s = "śŝşšș", t = "ţťŧț",
    u = "ùúûüũūŭůűų", w = "ŵ", y = "ýÿŷ", z = "źżž", ae = "æ", oe = "œ", ss = "ß", th = "þ",
    ["'"] = "‘’ʼ", ['"'] = "“”", ["-"] = "‐‑‒–\226\128\148",
}
local CHAR = "[\194-\244][\128-\191]*"
local FOLD = {}
for plain, marked in pairs(PLAIN) do
    for char in marked:gmatch(CHAR) do FOLD[char] = plain end
end

local function lower(text)
    local ok, utf8proc = pcall(require, "ffi/utf8proc")
    if ok then
        local done, out = pcall(utf8proc.lowercase, text)
        if done and type(out) == "string" then return out end
    end
    return text:lower()
end

-- Lower case without accents, for matching what someone typed.
function OfflineLibrary.fold(value)
    if type(value) ~= "string" then return "" end
    return (lower(value):gsub(CHAR, FOLD))
end

-- A sort key made the way the server makes one ("Book 2" before "Book 10"),
-- for a book the server has not described yet.
function OfflineLibrary.sortKey(value)
    local text = OfflineLibrary.fold(value):gsub("^[%s%p]+", "")
    return (text:gsub("%d+", function(digits)
        local number = digits:gsub("^0+", "")
        return string.format("%04d", #number) .. number
    end))
end

-- The key an author is listed by, for which the server passes over every space and
-- punctuation mark: "A.J. Wills" comes after "Aaronovitch, Ben".
function OfflineLibrary.authorKey(name)
    return (OfflineLibrary.fold(name):gsub("[%s%p]+", ""))
end

local function letterOfKey(key)
    return key and ListData.letterOf(key) or "#"
end

-- ------------------------------------------------------------------ entries

-- A book the server has not described yet: the title and authors KOReader read
-- from the file when it opened it (props, its doc_props), else the file name.
function OfflineLibrary.fileEntry(id, path, props)
    props = type(props) == "table" and props or {}
    local name = tostring(path or ""):match("([^/]+)$") or ""
    local stem, ext = name:match("^(.+)%.([^.]+)$")
    local authors, author_entries = {}, {}
    for author in tostring(props.authors or ""):gmatch("[^\n]+") do
        author = trim(author)
        if author then
            table.insert(authors, author)
            table.insert(author_entries, { name = author, sortKey = OfflineLibrary.authorKey(author) })
        end
    end
    local title = trim(props.title) or trim(stem) or trim(name) or tostring(id)
    return {
        id = id,
        title = title,
        authors = authors,
        formats = ext and { ext:lower() } or {},
        hasCover = false,
        titleKey = OfflineLibrary.sortKey(title),
        authorKey = author_entries[1] and author_entries[1].sortKey,
        authorEntries = author_entries,
        seriesEntries = {},
        collectionIds = {},
        smartScopeIds = {},
    }
end

-- ------------------------------------------------------------------ sorting

-- keys: { value = fn(item), desc = bool }, compared in turn. A missing value
-- comes last whichever way the list runs, as the server orders it.
local function sortBy(items, keys)
    local out = {}
    for i, item in ipairs(items) do out[i] = item end
    table.sort(out, function(a, b)
        for _i, key in ipairs(keys) do
            local x, y = key.value(a), key.value(b)
            if x ~= y then
                if x == nil then return false end
                if y == nil then return true end
                if key.desc then return x > y end
                return x < y
            end
        end
        return false
    end)
    return out
end

local function field(name) return function(entry) return entry[name] end end
local BY_ID = { value = field("id") }
local BY_TITLE = { value = field("titleKey") }

local function membership(entry, series)
    for _i, member in ipairs(entry.seriesEntries or {}) do
        if series == nil and (entry.seriesId == nil or member.id == entry.seriesId) then return member end
        if series ~= nil and (member.id == series.id or series.id == nil and member.name == series.name) then return member end
    end
    return nil
end

local function memberKey(series, name)
    return function(entry)
        local member = membership(entry, series)
        return member and member[name]
    end
end

-- A book known only by its year counts as published on the first day of it.
local function publishedOn(entry)
    return entry.publishedDate or entry.publishedYear and string.format("%04d-01-01", entry.publishedYear) or nil
end

local function sortKeys(sort, desc, series)
    if sort == "author" then return { { value = field("authorKey"), desc = desc }, BY_TITLE, BY_ID } end
    if sort == "published" then return { { value = publishedOn, desc = desc }, BY_TITLE, BY_ID } end
    if sort == "recently_added" then return { { value = field("addedAt"), desc = desc }, BY_ID } end
    if sort == "recently_updated" then return { { value = field("updatedAt"), desc = desc }, BY_ID } end
    if sort == "recently_read" then
        return { { value = field("lastReadAt"), desc = desc }, { value = field("statusUpdatedAt"), desc = desc }, BY_ID }
    end
    if sort == "series" then
        local place = { value = memberKey(series, "position"), desc = desc }
        if series then return { place, BY_TITLE, BY_ID } end
        return { { value = memberKey(nil, "sortKey"), desc = desc }, { value = memberKey(nil, "id"), desc = desc }, place, BY_ID }
    end
    return { { value = field("titleKey"), desc = desc }, BY_ID }
end

-- ----------------------------------------------------------------- filtering

local function has(list, value)
    for _i, item in ipairs(list or {}) do
        if item == value then return true end
    end
    return false
end

local function digits(value)
    return (tostring(value or ""):gsub("[%s%-]", ""):upper())
end

local function textMatches(entry, needle, isbn)
    if OfflineLibrary.fold(entry.title):find(needle, 1, true) then return true end
    for _i, name in ipairs(entry.authors or {}) do
        if OfflineLibrary.fold(name):find(needle, 1, true) then return true end
    end
    for _i, series in ipairs(entry.seriesEntries or {}) do
        if OfflineLibrary.fold(series.name):find(needle, 1, true) then return true end
    end
    return isbn ~= "" and (digits(entry.isbn13) == isbn or digits(entry.isbn10) == isbn)
end

local function seriesOf(query)
    if query.seriesId then return { id = tonumber(query.seriesId) } end
    if query.series then return { name = tostring(query.series) } end
    return nil
end

-- The books a list request asks for. The device filters are left out on
-- purpose: every book here is on this device.
function OfflineLibrary.select(entries, query)
    local series = seriesOf(query)
    local needle = trim(query.q) and OfflineLibrary.fold(trim(query.q):gsub("%s+", " "))
    local isbn = needle and digits(query.q)
    local out = {}
    for _i, entry in ipairs(entries) do
        local keep = (not query.libraryId or entry.libraryId == tonumber(query.libraryId))
            and (not query.collectionId or has(entry.collectionIds, tonumber(query.collectionId)))
            and (not query.smartScopeId or has(entry.smartScopeIds, tonumber(query.smartScopeId)))
            and (not query.author or has(entry.authors, tostring(query.author)))
            and (not query.readStatus or OfflineLibrary.bucketOf(entry) == query.readStatus)
            and (not query.format or has(entry.formats, tostring(query.format):lower()))
            and (not series or membership(entry, series) ~= nil)
            and (not needle or textMatches(entry, needle, isbn))
        if keep then table.insert(out, entry) end
    end
    return out, series
end

-- ------------------------------------------------------------------- paging

local function bucketsOf(items, key_of)
    local out, seen = {}, {}
    for i, item in ipairs(items) do
        local letter = letterOfKey(key_of(item))
        if not seen[letter] then
            seen[letter] = true
            table.insert(out, { key = letter, index = i - 1 })
        end
    end
    return out
end

-- One screen of a list. A page past the end, which a list that was longer with
-- a connection asks for, is the first one.
local function pageOf(items, query, size)
    size = math.max(1, math.floor(tonumber(size) or 1))
    local total = #items
    local page = math.max(1, math.floor(tonumber(query.page) or 1))
    local offset = tonumber(query.offset)
    local start = offset and math.max(0, math.floor(offset)) or (page - 1) * size
    if start >= total then
        start, page = 0, 1
        offset = offset and 0 or nil
    end
    local out = {}
    for i = start + 1, math.min(total, start + size) do table.insert(out, items[i]) end
    return {
        items = out,
        total = total,
        page = page,
        size = size,
        offset = offset and start or nil,
        hasNext = start + size < total,
        hasPrevious = start > 0,
    }
end

-- -------------------------------------------------------------------- books

-- In a series' list a book carries its place in that series, which for a book
-- in two of them is not the one it carries elsewhere.
local function asMember(entry, series)
    local member = membership(entry, series)
    if not member or (entry.seriesId == member.id and entry.seriesIndex == member.seriesIndex) then return entry end
    local out = {}
    for key, value in pairs(entry) do out[key] = value end
    out.seriesId, out.seriesName, out.seriesIndex = member.id, member.name, member.seriesIndex
    return out
end

-- The body of a book list request. query: what the server would have been
-- asked. size: books per screen.
function OfflineLibrary.books(entries, query, size)
    query = query or {}
    local sort = query.sort or "title"
    local found, series = OfflineLibrary.select(entries, query)
    local sorted = sortBy(found, sortKeys(sort, query.order == "desc", series))
    if series then
        for i, entry in ipairs(sorted) do sorted[i] = asMember(entry, series) end
    end
    local body = pageOf(sorted, query, size)
    if sort == "title" then body.buckets = bucketsOf(sorted, field("titleKey"))
    elseif sort == "author" then body.buckets = bucketsOf(sorted, field("authorKey")) end
    if series then
        -- Counted without the reading filter: they describe the series.
        local all = query.readStatus and OfflineLibrary.select(entries, { seriesId = query.seriesId, series = query.series }) or found
        local summary = { total = #all, finished = 0, reading = 0 }
        for _i, entry in ipairs(all) do
            local bucket = OfflineLibrary.bucketOf(entry)
            if summary[bucket] then summary[bucket] = summary[bucket] + 1 end
        end
        local member = all[1] and membership(all[1], series)
        summary.bookCount = math.max(member and tonumber(member.bookCount) or 0, #all)
        body.seriesSummary = summary
    elseif query.author then
        for _i, entry in ipairs(found) do
            for _j, author in ipairs(entry.authorEntries or {}) do
                if author.name == tostring(query.author) then
                    body.authorSummary = { id = author.id, name = author.name, hasPhoto = author.hasPhoto == true }
                    return body
                end
            end
        end
    end
    return body
end

-- ------------------------------------------------------- authors and series

local function countGroup(group)
    group.count = #group.books
    group.readingCount, group.finishedCount = 0, 0
    for _i, entry in ipairs(group.books) do
        local bucket = OfflineLibrary.bucketOf(entry)
        if bucket == "reading" then group.readingCount = group.readingCount + 1
        elseif bucket == "finished" then group.finishedCount = group.finishedCount + 1 end
    end
end

local function firstOf(items, limit)
    local out = {}
    for i = 1, math.min(limit, #items) do out[i] = items[i] end
    return out
end

-- The section body for groups: filtered, sorted and cut to a screen.
-- opts: q, sort, filter, page, offset. shows: what each filter keeps.
local function sectionBody(section, groups, opts, size, shows)
    local show = shows[opts.filter]
    local needle = trim(opts.q) and OfflineLibrary.fold(trim(opts.q):gsub("%s+", " "))
    local kept = {}
    for _i, group in ipairs(groups) do
        countGroup(group)
        if (not needle or OfflineLibrary.fold(group.title):find(needle, 1, true)) and (not show or show(group)) then
            table.insert(kept, group)
        end
    end
    local sort = opts.sort or "name"
    local by_name = { value = field("sort_key"), desc = sort == "name_desc" }
    local keys = { by_name, { value = field("title") } }
    if sort == "books" then table.insert(keys, 1, { value = field("count"), desc = true }) end
    local sorted = sortBy(kept, keys)
    local body = pageOf(sorted, opts, size)
    body.section = section
    body.query = opts.q
    body.sort = sort
    body.filter = opts.filter
    if sort ~= "books" then body.buckets = bucketsOf(sorted, field("sort_key")) end
    for _i, group in ipairs(body.items) do
        group.section = section
        group.letter = letterOfKey(group.sort_key)
    end
    return body
end

local AUTHOR_SHOWS = {
    reading = function(group) return group.readingCount > 0 end,
    finished = function(group) return group.finishedCount > 0 end,
}
-- A series is under way with a book in progress, or with some of it finished.
local SERIES_SHOWS = {
    reading = function(group) return group.readingCount > 0 or group.finishedCount > 0 and group.finishedCount < group.count end,
    finished = function(group) return group.finishedCount == group.count end,
}

local PREVIEW_TIER = { reading = 0, finished = 1, unread = 2 }
local AUTHOR_PREVIEW = {
    { value = function(entry) return PREVIEW_TIER[OfflineLibrary.bucketOf(entry)] end },
    { value = function(entry) return OfflineLibrary.bucketOf(entry) == "unread" and entry.addedAt or entry.lastReadAt end, desc = true },
    { value = field("id"), desc = true },
}

-- The series an author has the most books of here.
local function mainSeries(books)
    local counts, best = {}, nil
    for _i, entry in ipairs(books) do
        for _j, series in ipairs(entry.seriesEntries or {}) do
            local known = counts[series.name] or { name = series.name, key = series.sortKey or "", n = 0 }
            known.n = known.n + 1
            counts[series.name] = known
        end
    end
    for _name, series in pairs(counts) do
        if not best or series.n > best.n or series.n == best.n and series.key < best.key then best = series end
    end
    return best and best.name
end

function OfflineLibrary.authors(entries, opts, size)
    local groups, by_name = {}, {}
    for _i, entry in ipairs(entries) do
        for _j, author in ipairs(entry.authorEntries or {}) do
            local group = by_name[author.name]
            if not group then
                group = { id = author.name, title = author.name, authorId = author.id, sort_key = author.sortKey, hasPhoto = author.hasPhoto == true, books = {} }
                by_name[author.name] = group
                table.insert(groups, group)
            end
            -- A book the server has described says more than one it has not.
            group.authorId = group.authorId or author.id
            group.hasPhoto = group.hasPhoto or author.hasPhoto == true
            table.insert(group.books, entry)
        end
    end
    local body = sectionBody("authors", groups, opts or {}, size, AUTHOR_SHOWS)
    for _i, group in ipairs(body.items) do
        group.previewBooks = firstOf(sortBy(group.books, AUTHOR_PREVIEW), PREVIEW_LIMIT)
        group.seriesName = mainSeries(group.books)
    end
    return body
end

function OfflineLibrary.series(entries, opts, size)
    local groups, by_id = {}, {}
    for _i, entry in ipairs(entries) do
        for _j, series in ipairs(entry.seriesEntries or {}) do
            local group = by_id[series.id]
            if not group then
                group = { id = series.name, title = series.name, seriesId = series.id, sort_key = series.sortKey, expectedCount = series.bookCount, books = {} }
                by_id[series.id] = group
                table.insert(groups, group)
            end
            table.insert(group.books, entry)
        end
    end
    local body = sectionBody("series", groups, opts or {}, size, SERIES_SHOWS)
    for _i, group in ipairs(body.items) do
        local series = { id = group.seriesId }
        local members = sortBy(group.books, sortKeys("series", false, series))
        group.memberStates, group.authorNames, group.previewBooks = {}, {}, {}
        for i, entry in ipairs(members) do
            group.memberStates[i] = OfflineLibrary.bucketOf(entry)
            if i <= PREVIEW_LIMIT then group.previewBooks[i] = asMember(entry, series) end
            local first = entry.authors and entry.authors[1]
            if first and #group.authorNames < SERIES_AUTHOR_LIMIT and not has(group.authorNames, first) then
                table.insert(group.authorNames, first)
            end
        end
    end
    return body
end

-- ------------------------------------------------------------------ shelves

-- Every shelf holding a book that is here, and how many hold none. names: the
-- shelves the server listed ({ libraries, collections, smartScopes }).
function OfflineLibrary.shelves(entries, names)
    names = names or {}
    local out = { empty = 0 }
    local function group(section, list, query_key)
        local kept = {}
        for _i, shelf in ipairs(list or {}) do
            local books = OfflineLibrary.select(entries, { [query_key] = shelf.id })
            if #books == 0 then
                out.empty = out.empty + 1
            else
                local entry = { id = shelf.id, title = shelf.name, section = section, books = books }
                countGroup(entry)
                entry.previewBooks = firstOf(sortBy(books, sortKeys("recently_added", true)), PREVIEW_LIMIT)
                table.insert(kept, entry)
            end
        end
        out[section] = kept
    end
    group("libraries", names.libraries, "libraryId")
    group("collections", names.collections, "collectionId")
    group("smart-scopes", names.smartScopes, "smartScopeId")
    return out
end

-- ------------------------------------------------------------------- search

-- Authors, series and books for one query, as the search page takes them.
function OfflineLibrary.search(entries, q, limits)
    local books = OfflineLibrary.books(entries, { q = q, sort = "title" }, limits.books)
    return {
        authors = OfflineLibrary.authors(entries, { q = q }, limits.entries).items,
        series = OfflineLibrary.series(entries, { q = q }, limits.entries).items,
        books = books.items,
        books_total = books.total,
    }
end

return OfflineLibrary
