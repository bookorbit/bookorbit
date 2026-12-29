-- The library as this device answers it without a connection: the server's
-- sorting, filters, paging and grouping over the books that are here.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;koreader-plugin/spec/?.lua;" .. package.path
package.loaded["gettext"] = function(text) return text end
package.loaded["ffi/util"] = { template = function(text) return text end }
package.loaded["bookorbit_board_data"] = {}
-- KOReader's lower case, as far as these titles need it.
local UPPER = { ["É"] = "é", ["Ë"] = "ë", ["Ł"] = "ł", ["Æ"] = "æ", ["Œ"] = "œ", ["Þ"] = "þ" }
package.loaded["ffi/utf8proc"] = {
    lowercase = function(text) return (text:lower():gsub("[\194-\244][\128-\191]*", UPPER)) end,
}

local Library = require("bookorbit_offline_library")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)), 2)
    end
end

local function ids(items)
    local out = {}
    for _, item in ipairs(items) do table.insert(out, tostring(item.id)) end
    return table.concat(out, ",")
end

local function letters(buckets)
    local out = {}
    for _, bucket in ipairs(buckets or {}) do table.insert(out, bucket.key .. bucket.index) end
    return table.concat(out, ",")
end

-- ------------------------------------------------------------- text keys

assertEqual(Library.fold("ÉMILE Łódź"), "emile lodz", "accents and case fold away")
assertEqual(Library.fold("Straße Æsir Œuvre Þórr"), "strasse aesir oeuvre thorr", "letters that stand for two are spelled out")
assertEqual(Library.fold("‘Tis “so” – new"), "'tis \"so\" - new", "typographic marks match the typed ones")
assertEqual(Library.fold("戦争"), "戦争", "other scripts are left as they are")
assertEqual(Library.fold(nil), "", "no text folds to none")
assertEqual(Library.sortKey("Book 2") < Library.sortKey("Book 10"), true, "numbers sort as numbers")
assertEqual(Library.sortKey("Book 007"), Library.sortKey("book 7"), "leading zeros do not count")
assertEqual(Library.sortKey("\"...And Then\""), Library.sortKey("And Then\""), "nor does leading punctuation")
package.loaded["ffi/utf8proc"].lowercase = function() error("broken") end
assertEqual(Library.fold("DUNE"), "dune", "without KOReader's lower case plain letters still fold")
package.loaded["ffi/utf8proc"].lowercase = function(text) return (text:lower():gsub("[\194-\244][\128-\191]*", UPPER)) end

-- ------------------------------------------------------------- the books

local authors = {
    herbert = { id = 11, name = "Frank Herbert", sortKey = "herbert, frank", hasPhoto = true },
    bronte = { id = 12, name = "Emily Brontë", sortKey = "bronte, emily", hasPhoto = false },
    gaiman = { id = 13, name = "Neil Gaiman", sortKey = "gaiman, neil", hasPhoto = false },
    pratchett = { id = 14, name = "Terry Pratchett", sortKey = "pratchett, terry", hasPhoto = false },
}
local function book(id, title, fields)
    fields = fields or {}
    fields.id, fields.title = id, title
    fields.titleKey = fields.titleKey or Library.sortKey(title)
    fields.authorEntries = fields.by or {}
    fields.by = nil
    fields.authors = {}
    for _, author in ipairs(fields.authorEntries) do table.insert(fields.authors, author.name) end
    fields.authorKey = fields.authorEntries[1] and fields.authorEntries[1].sortKey
    fields.seriesEntries = fields.seriesEntries or {}
    fields.collectionIds = fields.collectionIds or {}
    fields.smartScopeIds = fields.smartScopeIds or {}
    fields.formats = fields.formats or { "epub" }
    return fields
end
local function dune(index, position)
    return { id = 100, name = "Dune", sortKey = "dune", seriesIndex = index, position = position, bookCount = 6 }
end
local entries = {
    book(1, "Dune", { by = { authors.herbert }, libraryId = 1, readStatus = "read", lastReadAt = "2026-05-01T00:00:00Z", addedAt = "2026-01-01T00:00:00Z",
        publishedDate = "1965-08-01", isbn13 = "9780441172719", seriesId = 100, seriesName = "Dune", seriesIndex = "1", seriesEntries = { dune("1", 1) },
        collectionIds = { 7 }, smartScopeIds = { 9 } }),
    book(2, "Children of Dune", { by = { authors.herbert }, libraryId = 1, readStatus = "reading", lastReadAt = "2026-06-01T00:00:00Z",
        addedAt = "2026-01-03T00:00:00Z", publishedDate = "1976-04-01", seriesId = 100, seriesName = "Dune", seriesIndex = "3", seriesEntries = { dune("3", 3) },
        collectionIds = { 7, 8 } }),
    book(3, "Dune Messiah", { by = { authors.herbert }, libraryId = 1, addedAt = "2026-01-02T00:00:00Z", publishedDate = "1969-10-15",
        seriesId = 100, seriesName = "Dune", seriesIndex = "2", seriesEntries = { dune("2", 2) } }),
    book(4, "Wuthering Heights", { by = { authors.bronte }, libraryId = 2, readStatus = "on_hold", lastReadAt = "2026-04-01T00:00:00Z",
        addedAt = "2026-02-01T00:00:00Z", formats = { "pdf", "mobi" }, isbn10 = "014143955X" }),
    book(5, "Good Omens", { by = { authors.pratchett, authors.gaiman }, libraryId = 2, readStatus = "abandoned", addedAt = "2026-03-01T00:00:00Z",
        publishedDate = "1990-05-10", smartScopeIds = { 9 } }),
    -- One the server has not described: only what KOReader read from the file.
    Library.fileEntry(6, "/path/to/library/90 Days.EPUB", nil),
}

local undescribed = entries[6]
assertEqual(undescribed.title, "90 Days", "an undescribed book is named by its file")
assertEqual(undescribed.formats[1], "epub", "with the file's format")
local from_props = Library.fileEntry(8, "/path/to/library/x.epub", { title = " The Real Title ", authors = "First Author\n Second Author\n" })
assertEqual(from_props.title, "The Real Title", "or by the title KOReader read from it")
assertEqual(table.concat(from_props.authors, "|"), "First Author|Second Author", "with its authors, one a line")
assertEqual(from_props.authorKey, "firstauthor", "sorted by the first, as the server sorts authors")
assertEqual(Library.fileEntry(9, "/path/to/library/README", {}).title, "README", "a file without an extension keeps its name")
assertEqual(#Library.fileEntry(9, "/path/to/library/README", {}).formats, 0, "and no format")
assertEqual(Library.fileEntry(9, nil, nil).title, "9", "nothing known at all still gives it a title")

-- --------------------------------------------------------------- sorting

local function sorted(sort, order, query)
    query = query or {}
    query.sort, query.order = sort, order
    return ids(Library.books(entries, query, 50).items)
end
assertEqual(sorted("title", "asc"), "6,2,1,3,5,4", "by title")
assertEqual(sorted("title", "desc"), "4,5,3,1,2,6", "and backwards")
assertEqual(sorted(nil, nil), "6,2,1,3,5,4", "a list without a sort is by title")
assertEqual(sorted("author", "asc"), "4,2,1,3,5,6", "by the first author, then title; a book without one last")
assertEqual(sorted("author", "desc"), "5,2,1,3,4,6", "backwards the titles still run forward, and a book without an author is still last")
assertEqual(sorted("recently_read", "desc"), "2,1,4,3,5,6", "by when it was read, unread books last")
assertEqual(sorted("recently_read", "asc"), "4,1,2,3,5,6", "oldest first too")
assertEqual(sorted("recently_added", "desc"), "5,4,2,3,1,6", "by when it was added")
assertEqual(sorted("recently_added", "asc"), "1,3,2,4,5,6", "and oldest first")
assertEqual(sorted("published", "desc"), "5,2,3,1,6,4", "by when it was published, books without a date last by title")
assertEqual(sorted("published", "asc"), "1,3,2,5,6,4", "and oldest first")
assertEqual(sorted("series", "asc"), "1,3,2,4,5,6", "by series and place in it, books in none last as they were added")
assertEqual(sorted("series", "desc"), "2,3,1,4,5,6", "and backwards")
assertEqual(sorted("recently_updated", "desc"), "1,2,3,4,5,6", "a sort nothing has a value for falls back to the order of the ids")
assertEqual(ids(entries), "1,2,3,4,5,6", "sorting leaves the kept books as they were")

-- --------------------------------------------------------------- filters

local function matching(query) return ids((Library.select(entries, query))) end
assertEqual(matching({}), "1,2,3,4,5,6", "no filter keeps every book")
assertEqual(matching({ readStatus = "reading" }), "2,4", "a paused book counts as being read")
assertEqual(matching({ readStatus = "finished" }), "1,5", "an abandoned one as done with")
assertEqual(matching({ readStatus = "unread" }), "3,6", "one without a status as unread")
for status, bucket in pairs({ rereading = "reading", skimmed = "finished", want_to_read = "unread", unread = "unread" }) do
    assertEqual(Library.bucketOf({ readStatus = status }), bucket, status .. " is " .. bucket)
end
assertEqual(matching({ libraryId = 2 }), "4,5", "by library")
assertEqual(matching({ libraryId = "2" }), "4,5", "also as text, as a saved request has it")
assertEqual(matching({ collectionId = 7 }), "1,2", "by collection")
assertEqual(matching({ smartScopeId = 9 }), "1,5", "by smart scope")
assertEqual(matching({ author = "Neil Gaiman" }), "5", "by any of its authors")
assertEqual(matching({ author = "neil" }), "", "but by the whole name")
assertEqual(matching({ format = "MOBI" }), "4", "by any of its formats")
assertEqual(matching({ seriesId = 100 }), "1,2,3", "by series")
assertEqual(matching({ series = "Dune" }), "1,2,3", "or by its name, when only that is known")
assertEqual(matching({ series = "Discworld" }), "", "a series with nothing here is empty")
assertEqual(matching({ libraryId = 1, collectionId = 7, readStatus = "finished" }), "1", "filters add up")
-- What a list asked of the server about this device says nothing here.
assertEqual(matching({ ids = "1,2", on_device_filter = true }), "1,2,3,4,5,6", "every book here is on this device")
assertEqual(matching({ not_on_device_filter = true, excludeIds = "1" }), "1,2,3,4,5,6", "whichever way it was asked")


assertEqual(matching({ q = "dune" }), "1,2,3", "a search matches titles")
assertEqual(matching({ q = "HERBERT" }), "1,2,3", "and authors, in any case")
assertEqual(matching({ q = "bronte" }), "4", "without the accent the name has")
assertEqual(matching({ q = "BRONTË" }), "4", "or with it")
assertEqual(matching({ q = "  good   omens " }), "5", "spaces do not matter")
assertEqual(matching({ q = "978-0-441-17271-9" }), "1", "an ISBN matches however it is written")
assertEqual(matching({ q = "014143955x" }), "4", "the short one too")
assertEqual(matching({ q = "97804411" }), "", "but only as a whole")
assertEqual(matching({ q = "%d+" }), "", "what was typed is text, not a pattern")
assertEqual(matching({ q = "   " }), "1,2,3,4,5,6", "a blank search is none")
local in_series = { book(20, "The Colour of Magic", { seriesEntries = { { id = 200, name = "Discworld", sortKey = "discworld" } } }) }
assertEqual(ids((Library.select(in_series, { q = "discw" }))), "20", "a book is found by the name of its series")

-- The server passes over spaces and punctuation when it sorts by author.
local names = {}
for index, name in ipairs({ "Leckie, Ann", "A.J. Wills", "Aaronovitch, Ben", "Le Guin, Ursula" }) do
    names[index] = book(60 + index, "Same", { by = { { id = 60 + index, name = name, sortKey = Library.authorKey(name) } } })
end
assertEqual(ids(Library.books(names, { sort = "author" }, 10).items), "63,62,61,64", "by author the marks in a name do not count")
assertEqual(Library.authorKey("É. O'Brien, Jr."), "eobrienjr", "nor its accents")

-- A book with a year and no date was published on the first day of that year.
local dated = {
    book(71, "B", { publishedYear = 1885 }), book(72, "A", { publishedDate = "1885-01-02" }), book(73, "A", { publishedYear = 1884, publishedDate = "1886-05-05" }), book(74, "C", {}),
}
assertEqual(ids(Library.books(dated, { sort = "published", order = "asc" }, 10).items), "71,72,73,74", "a year alone counts as its first day, a date over a year")
assertEqual(ids(Library.books(dated, { sort = "published", order = "desc" }, 10).items), "73,72,71,74", "and none at all is last either way")

-- Among books never opened, or opened at once, the one marked last comes first.
local marked = {
    book(81, "A", { statusUpdatedAt = "2026-02-01T00:00:00.000Z" }), book(82, "B", { lastReadAt = "2026-01-01T00:00:00.000Z" }), book(83, "C", {}),
    book(84, "D", { statusUpdatedAt = "2026-03-01T00:00:00.000Z" }),
}
assertEqual(ids(Library.books(marked, { sort = "recently_read", order = "desc" }, 10).items), "82,84,81,83", "a book read comes before those only marked")
assertEqual(ids(Library.books(marked, { sort = "recently_read", order = "asc" }, 10).items), "82,81,84,83", "which run the same way as the list")

-- ---------------------------------------------------------------- paging

local function page(query, size) return Library.books(entries, query, size) end
local body = page({ page = 1 }, 4)
assertEqual(ids(body.items) .. "/" .. body.total, "6,2,1,3/6", "a page holds a screen of books")
assertEqual(tostring(body.hasNext) .. tostring(body.hasPrevious) .. body.page .. body.size, "truefalse14", "and says what is around it")
body = page({ page = 2 }, 4)
assertEqual(ids(body.items), "5,4", "the last page holds the rest")
assertEqual(tostring(body.hasNext) .. tostring(body.hasPrevious) .. body.page, "falsetrue2", "with nothing after it")
assertEqual(body.offset, nil, "a page asked for by number has no offset")
body = page({ page = 9 }, 4)
assertEqual(ids(body.items) .. "/" .. body.page, "6,2,1,3/1", "a page past the end, from a longer list online, is the first")
assertEqual(body.hasPrevious, false, "with nothing before it")
body = page({ page = 2, offset = 3 }, 2)
assertEqual(ids(body.items) .. "/" .. body.offset, "3,5/3", "an offset wins over a page number")
assertEqual(tostring(body.hasNext) .. tostring(body.hasPrevious), "truetrue", "and has neighbours of its own")
assertEqual(page({ offset = 4 }, 2).hasNext, false, "up to the end")
body = page({ offset = 60 }, 2)
assertEqual(ids(body.items) .. "/" .. body.offset, "6,2/0", "an offset past the end is the start")
assertEqual(ids(page({ offset = -5 }, 2).items), "6,2", "and so is one before it")
body = page({ q = "nothing like it" }, 4)
assertEqual(#body.items .. "/" .. body.total .. "/" .. body.page, "0/0/1", "an empty list has one empty page")
assertEqual(tostring(body.hasNext) .. tostring(body.hasPrevious), "falsefalse", "with nothing around it")
assertEqual(#page({}, 0).items, 1, "a screen always fits something")

assertEqual(letters(page({}, 2).buckets), "#0,C1,D2,G4,W5", "letters point into the whole list, not the page")
assertEqual(letters(page({ sort = "title", order = "desc" }, 2).buckets), "W0,G1,D2,C4,#5", "in the order the list runs")
assertEqual(letters(page({ sort = "author" }, 2).buckets), "B0,H1,P4,#5", "by author they are the author's")
assertEqual(page({ sort = "recently_added" }, 2).buckets, nil, "a list by date has none")

-- ------------------------------------------- a series and an author's page

body = page({ seriesId = 100, sort = "series" }, 50)
assertEqual(ids(body.items), "1,3,2", "a series runs by place")
local summary = body.seriesSummary
assertEqual(summary.total .. "/" .. summary.finished .. "/" .. summary.reading .. "/" .. summary.bookCount, "3/1/1/6",
    "its summary counts what is here, against how many there are")
body = page({ seriesId = 100, sort = "series", readStatus = "unread" }, 50)
assertEqual(ids(body.items), "3", "a filter narrows the books")
assertEqual(body.seriesSummary.total .. "/" .. body.seriesSummary.finished, "3/1", "but not what the summary says of the series")
assertEqual(page({ series = "Dune", sort = "series", readStatus = "unread" }, 50).seriesSummary.total, 3, "nor when it is asked for by name")
assertEqual(page({}, 50).seriesSummary, nil, "other lists have no summary")

-- A book in two series carries, in each one's list, its place in that one.
local twice = book(30, "Crossover", { seriesId = 1, seriesName = "First", seriesIndex = "4", seriesEntries = {
    { id = 1, name = "First", sortKey = "first", seriesIndex = "4", position = 4, bookCount = 4 },
    { id = 2, name = "Second", sortKey = "second", seriesIndex = "9", position = 1, bookCount = 1 } } })
local there = Library.books({ twice }, { seriesId = 2, sort = "series" }, 10).items[1]
assertEqual(there.seriesName .. there.seriesIndex, "Second9", "in the second series it is number nine")
assertEqual(twice.seriesName .. twice.seriesIndex, "First4", "and the kept book is not changed by it")
assertEqual(Library.books({ twice }, { seriesId = 1 }, 10).items[1].seriesIndex, "4", "in the first it is number four")

body = page({ author = "Frank Herbert" }, 50)
assertEqual(body.authorSummary.id .. body.authorSummary.name .. tostring(body.authorSummary.hasPhoto), "11Frank Herberttrue", "an author's page has their photo")
assertEqual(page({ author = "Nobody" }, 50).authorSummary, nil, "one with nothing here has no summary")

-- ------------------------------------------------------- authors and series

local function authorPage(opts, size) return Library.authors(entries, opts or {}, size or 50) end
body = authorPage()
assertEqual(ids(body.items), "Emily Brontë,Neil Gaiman,Frank Herbert,Terry Pratchett", "authors run by their sort name")
assertEqual(letters(body.buckets), "B0,G1,H2,P3", "with a letter each")
local herbert = body.items[3]
assertEqual(herbert.count .. "/" .. herbert.readingCount .. "/" .. herbert.finishedCount, "3/1/1", "with how many books, and how far along")
assertEqual(herbert.authorId .. tostring(herbert.hasPhoto) .. herbert.letter .. herbert.section, "11trueHauthors", "their photo and letter")
assertEqual(ids(herbert.previewBooks), "2,1,3", "their books, the one being read first, then finished, then new")
assertEqual(herbert.seriesName, "Dune", "and the series most of them are in")
assertEqual(ids(authorPage({ sort = "name_desc" }).items), "Terry Pratchett,Frank Herbert,Neil Gaiman,Emily Brontë", "backwards")
body = authorPage({ sort = "books" })
assertEqual(ids(body.items), "Frank Herbert,Emily Brontë,Neil Gaiman,Terry Pratchett", "or by how many books, then name")
assertEqual(body.buckets, nil, "which has no letters")
assertEqual(ids(authorPage({ filter = "reading" }).items), "Emily Brontë,Frank Herbert", "only those with a book being read")
assertEqual(ids(authorPage({ filter = "finished" }).items), "Neil Gaiman,Frank Herbert,Terry Pratchett", "or with one finished")
assertEqual(ids(authorPage({ q = "BRONTE" }).items), "Emily Brontë", "or by name")
body = authorPage({ page = 2 }, 3)
assertEqual(ids(body.items) .. "/" .. body.total .. tostring(body.hasNext), "Terry Pratchett/4false", "a page at a time")
-- The same author from a book the server described and one it did not.
local half_known = { Library.fileEntry(40, "/path/to/library/a.epub", { title = "A", authors = "Frank Herbert" }), entries[1] }
herbert = Library.authors(half_known, {}, 10).items[1]
assertEqual(herbert.count .. "/" .. herbert.authorId .. tostring(herbert.hasPhoto), "2/11true", "is one author, with what the server said of them")

local discworld = { id = 300, name = "Discworld", sortKey = "discworld", bookCount = 41 }
local function volume(id, index, status, by)
    local member = {}
    for key, value in pairs(discworld) do member[key] = value end
    member.seriesIndex, member.position = tostring(index), index
    return book(id, "Volume " .. index, { by = by or { authors.pratchett }, readStatus = status, seriesId = 300, seriesName = "Discworld",
        seriesIndex = tostring(index), seriesEntries = { member } })
end
local with_series = { entries[3], entries[1], entries[2], volume(51, 5, "read"), volume(52, 2, "read", { authors.gaiman }), volume(53, 10, "skimmed"),
    volume(54, 1, "read", { authors.bronte }), entries[4] }
local function seriesPage(opts, size) return Library.series(with_series, opts or {}, size or 50) end
body = seriesPage()
assertEqual(ids(body.items), "Discworld,Dune", "series run by name")
local first, second = body.items[1], body.items[2]
assertEqual(second.seriesId .. "/" .. second.count .. "/" .. second.expectedCount, "100/3/6", "with how many of their books are here")
assertEqual(table.concat(second.memberStates, ","), "finished,unread,reading", "and how each stands, in the series' order")
assertEqual(ids(second.previewBooks), "1,3,2", "their first books")
assertEqual(ids(first.previewBooks), "54,52,51", "three of them at most, by place rather than as text")
assertEqual(table.concat(first.authorNames, "|"), "Emily Brontë|Neil Gaiman", "and at most two authors, in the order they appear")
assertEqual(ids(seriesPage({ sort = "books" }).items), "Discworld,Dune", "by how many books")
assertEqual(ids(seriesPage({ sort = "name_desc" }).items), "Dune,Discworld", "or backwards")
assertEqual(ids(seriesPage({ filter = "reading" }).items), "Dune", "under way is a book in progress")
assertEqual(ids(seriesPage({ filter = "finished" }).items), "Discworld", "finished is every book here")
assertEqual(ids(Library.series({ entries[1], entries[3] }, { filter = "reading" }, 10).items), "Dune", "some finished and some not is under way as well")
assertEqual(ids(Library.series({ entries[3] }, { filter = "reading" }, 10).items), "", "nothing started is not")
assertEqual(ids(seriesPage({ q = "disc" }).items), "Discworld", "by name")
assertEqual(ids(Library.series({ twice }, {}, 10).items), "First,Second", "a book in two series is in both")
assertEqual(Library.series({ twice }, {}, 10).items[2].previewBooks[1].seriesIndex, "9", "with its place in each")

-- --------------------------------------------------------------- shelves

local shelves = Library.shelves(entries, {
    libraries = { { id = 1, name = "Fiction" }, { id = 2, name = "Classics" }, { id = 3, name = "Empty" } },
    collections = { { id = 7, name = "Desert" }, { id = 70, name = "Not here" }, { id = 8, name = "Two" } },
    smartScopes = { { id = 9, name = "Favourites" }, { id = 90, name = "Nothing yet" } },
})
assertEqual(ids(shelves.libraries) .. "|" .. ids(shelves.collections) .. "|" .. ids(shelves["smart-scopes"]), "1,2|7,8|9",
    "shelves with a book here are listed, in the server's order")
assertEqual(shelves.empty, 3, "the others are counted")
local fiction = shelves.libraries[1]
assertEqual(fiction.title .. "/" .. fiction.section .. "/" .. fiction.count .. "/" .. fiction.readingCount .. "/" .. fiction.finishedCount, "Fiction/libraries/3/1/1",
    "each with its name and how its books stand")
assertEqual(ids(fiction.previewBooks), "2,3,1", "and the newest of them")
shelves = Library.shelves(entries, nil)
assertEqual(#shelves.libraries + #shelves.collections + #shelves["smart-scopes"] + shelves.empty, 0, "before the server named any there are none")
assertEqual(Library.shelves({}, { libraries = { { id = 1, name = "Fiction" } } }).empty, 1, "with no book here every shelf is empty")

-- ---------------------------------------------------------------- search

local limits = { entries = 1, books = 2 }
local results = Library.search(entries, "dune", limits)
assertEqual(ids(results.books) .. "/" .. results.books_total, "2,1/3", "a search shows the first books and counts them all")
assertEqual(ids(results.series) .. "/" .. #results.authors, "Dune/0", "with the series that match")
results = Library.search(entries, "Emily Bronte", limits)
assertEqual(ids(results.authors) .. "/" .. ids(results.books), "Emily Brontë/4", "an author is found with their books, accents or not")
results = Library.search(entries, "9780441172719", limits)
assertEqual(ids(results.books) .. "/" .. #results.authors .. "/" .. #results.series, "1/0/0", "an ISBN finds its book alone")
assertEqual(Library.search({}, "dune", limits).books_total, 0, "an empty device finds nothing")

print("bookorbit_offline_library_test.lua: ok")
