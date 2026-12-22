-- KOReader dates a note save only when the item flips between highlight and
-- note. Every note save calls ReaderHighlight:writePdfAnnotation("content",
-- item, ...), so the open book's highlight module is wrapped to stamp it then.

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path

local BookOrbitNoteStamp = require("bookorbit_note_stamp")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)))
    end
end

local calls = {}
local highlight = {
    writePdfAnnotation = function(self, action, item, content)
        table.insert(calls, { self = self, action = action, item = item, content = content })
        return "written"
    end,
}
local ui = { highlight = highlight }

assertEqual(BookOrbitNoteStamp.install(ui), true, "installs on an open book")
assertEqual(BookOrbitNoteStamp.install(ui), false, "installs once per book")

local before = os.date("%Y-%m-%d %H:%M:%S")
local item = { drawer = "lighten", datetime = "2026-07-08 09:00:00", note = "rewritten" }
assertEqual(highlight:writePdfAnnotation("content", item, "rewritten"), "written", "the original still runs")
assertEqual(#calls, 1, "the original is called once")
assertEqual(calls[1].action, "content", "with the same arguments")
assertEqual(calls[1].self, highlight, "on the same module")
assert(item.datetime_updated and item.datetime_updated >= before, "a note save dates the highlight")

local saved = { drawer = "lighten", datetime = "2026-07-08 09:00:00" }
highlight:writePdfAnnotation("save", saved)
assertEqual(saved.datetime_updated, nil, "other writes leave the date alone")

local dogear = { datetime = "2026-07-08 09:00:00", note = "page note" }
highlight:writePdfAnnotation("content", dogear, "page note")
assertEqual(dogear.datetime_updated, nil, "dogears are not touched")

assertEqual(BookOrbitNoteStamp.install({}), false, "a reader without highlights is left alone")

-- "Merge highlights" deletes the overlapping highlights and saves one new item
-- under the first one's datetime, without an edit time.
local function highlightItem(datetime, pos0, pos1, note)
    return { drawer = "lighten", datetime = datetime, pos0 = pos0, pos1 = pos1, note = note }
end

local first = highlightItem("2026-07-08 09:00:00", "/body/p[1]/text().0", "/body/p[1]/text().45")
local second = highlightItem("2026-07-08 09:01:00", "/body/p[1]/text().30", "/body/p[1]/text().80", "kept note")
local untouched = highlightItem("2026-07-08 09:02:00", "/body/p[2]/text().0", "/body/p[2]/text().10")
local reader = { annotation = { annotations = { first, second, untouched } } }
local merge_calls = {}
reader.highlight = {
    writePdfAnnotation = function() end,
    mergeHighlights = function(self, highlights)
        table.insert(merge_calls, { self = self, highlights = highlights })
        local annotations = reader.annotation.annotations
        table.remove(annotations, 2)
        table.remove(annotations, 1)
        table.insert(annotations, 1, highlightItem(first.datetime, first.pos0, second.pos1, second.note))
        return "merged"
    end,
}
assertEqual(BookOrbitNoteStamp.install(reader), true, "installs on a reader that can merge")

before = os.date("%Y-%m-%d %H:%M:%S")
local tapped = { 1, 2 }
assertEqual(reader.highlight:mergeHighlights(tapped), "merged", "the original merge still runs")
assertEqual(#merge_calls, 1, "the merge runs once")
assertEqual(merge_calls[1].self, reader.highlight, "on the same module")
assertEqual(merge_calls[1].highlights, tapped, "with the same highlights")
local merged = reader.annotation.annotations[1]
assertEqual(merged.datetime, first.datetime, "the merged highlight keeps its identity")
assert(merged.datetime_updated and merged.datetime_updated >= before, "the merge dates the highlight")
assertEqual(untouched.datetime_updated, nil, "highlights outside the merge are left alone")

assertEqual(highlight.mergeHighlights, nil, "a KOReader without merging gains no merge function")

print("bookorbit_note_stamp_test: ok")
