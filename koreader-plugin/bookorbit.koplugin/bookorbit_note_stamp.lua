--[[--
Dates the edits in the open book that KOReader leaves undated.

KOReader stamps datetime_updated only when a note save flips an item between
highlight and note, so rewriting an existing note's text leaves no edit time
and the next sync can only date it by when it ran: an older offline rewrite
then beats a later edit made elsewhere. Every note save, from the highlight
dialog or the bookmark list, ends in ReaderHighlight:writePdfAnnotation
("content", item, ...), for EPUBs too (it returns early there), so the open
book's ReaderHighlight is wrapped to stamp the item at that moment.

"Merge highlights" replaces the overlapping highlights with one new item that
keeps the first one's datetime and carries no edit time. Undated, the longer
highlight stays behind the upload watermark while the merged-away ones are
reported deleted, and the server is left with the first one's old range.
]]

local BookOrbitNoteStamp = {}

local INSTALLED = "_bookorbit_note_stamp"

local function stamp(item)
    item.datetime_updated = os.date("%Y-%m-%d %H:%M:%S")
end

local function wrapNoteSave(highlight)
    local original = highlight.writePdfAnnotation
    highlight.writePdfAnnotation = function(self, action, item, content)
        if action == "content" and type(item) == "table" and item.drawer then
            stamp(item)
        end
        return original(self, action, item, content)
    end
end

local function wrapMerge(highlight, ui)
    local original = highlight.mergeHighlights
    if type(original) ~= "function" then return end -- KOReader 2026.07 and older
    highlight.mergeHighlights = function(self, ...)
        local before = {}
        for _, item in ipairs(ui.annotation and ui.annotation.annotations or {}) do
            before[item] = true
        end
        local result = original(self, ...)
        for _, item in ipairs(ui.annotation and ui.annotation.annotations or {}) do
            if item.drawer and not before[item] then stamp(item) end
        end
        return result
    end
end

function BookOrbitNoteStamp.install(ui)
    local highlight = ui and ui.highlight
    if type(highlight) ~= "table" or highlight[INSTALLED] then return false end
    if type(highlight.writePdfAnnotation) ~= "function" then return false end
    wrapNoteSave(highlight)
    wrapMerge(highlight, ui)
    highlight[INSTALLED] = true
    return true
end

return BookOrbitNoteStamp
