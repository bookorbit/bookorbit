--[[--
The question Home asks once there is a connection again and books are waiting:
the books asked for without one, their sizes, and whether to download them now.
]]

local T = require("ffi/util").template
local _ = require("bookorbit_gettext")

local BoardMetrics = require("bookorbit_board_metrics")
local BoardUI = require("bookorbit_board_ui")
local CatalogUtil = require("bookorbit_catalog_util")
local DialogUI = require("bookorbit_dialog_ui")
local ListView = require("bookorbit_list_view")

local INK = BoardMetrics.INK
local px, lh1 = BoardMetrics.px, BoardMetrics.lh1
local text, vstack, hstack, space = BoardUI.text, BoardUI.vstack, BoardUI.hstack, BoardUI.space

local ROW_H, COVER_W, COVER_H = 64, 34, 51
local GAP, SIZE_W, BUTTON_H = 14, 66, 46

local WaitingSheet = {}

local function row(w, book, first)
    local gap = px(GAP)
    local line = math.max(1, px(first and 1 or 0.75))
    local tw = w - px(COVER_W) - 2 * gap - px(SIZE_W)
    local author = CatalogUtil.firstAuthor(book)
    return vstack({ w = w, h = px(ROW_H) }, {
        BoardUI.rect(w, line, first and INK.black or INK.gc),
        hstack({ w = w, h = px(ROW_H) - line, gap = gap }, {
            BoardUI.cover(book, px(COVER_W), px(COVER_H), { path = book.cover_path, border = math.max(1, px(1)), border_col = INK.gb }),
            vstack({ w = tw }, {
                text(book.title or _("Untitled"), { s = 15, b = true, w = tw, data = true }),
                author and space(nil, px(2)) or false,
                author and text(author, { s = 13, col = INK.g3, w = tw, data = true }) or false,
            }),
            text(CatalogUtil.formatBytes(book.sizeBytes), { s = 13, col = INK.g4, w = px(SIZE_W), align = "right" }),
        }),
    })
end

-- The size of them all, when the server gave every one of them.
local function totalSize(books)
    local total = 0
    for _i, book in ipairs(books) do
        if not book.sizeBytes then return nil end
        total = total + book.sizeBytes
    end
    return CatalogUtil.formatBytes(total)
end

local function build(books, w, max_h)
    local n = #books
    local sub = _.ngettext("You asked for this while offline", "You asked for these while offline", n)
    local size = totalSize(books)
    if size then sub = sub .. " · " .. size end
    local items = {
        -- TRANSLATORS: Books asked for while the device was offline. %1 is how many.
        text(n == 1 and _("Download the waiting book?") or T(_.ngettext("Download the %1 waiting book?", "Download the %1 waiting books?", n), n), { s = 20, b = true, w = w, lines = 2 }),
        text(sub, { s = 13, col = INK.g4, w = w }),
        space(nil, px(GAP)),
    }
    local room = max_h - lh1(20) - lh1(13) - 2 * px(GAP) - px(BUTTON_H)
    local shown = math.max(1, math.floor(room / px(ROW_H)))
    if shown < n then
        -- A line for the ones left out.
        shown = math.max(1, math.floor((room - lh1(13) - px(10)) / px(ROW_H)))
    end
    for i = 1, math.min(shown, n) do table.insert(items, row(w, books[i], i == 1)) end
    if shown < n then
        table.insert(items, space(nil, px(10)))
        table.insert(items, text(T(_.ngettext("and %1 more", "and %1 more", n - shown), n - shown), { s = 13, col = INK.g4, w = w }))
    end
    table.insert(items, space(nil, px(GAP)))
    local half = math.floor((w - px(10)) / 2)
    table.insert(items, hstack({ w = w, gap = px(10) }, {
        BoardUI.hit(ListView.pill(_("Not now"), { kind = "outline", h = BUTTON_H, w = half }), { kind = "close" }),
        -- TRANSLATORS: A button. %1 is how many books it downloads.
        BoardUI.hit(ListView.pill(T(_.pgettext("Number of books", "Download %1"), n), { icon = "download", h = BUTTON_H, w = w - half - px(10) }), { kind = "download" }),
    }))
    return { vstack({ w = w }, items) }
end

function WaitingSheet.open(catalog, books)
    for _i, book in ipairs(books) do book.cover_path = catalog:thumbnailDisplay(book) end
    return DialogUI.open{
        name = "bookorbit_waiting_books",
        build = function(page, sw, sh)
            return DialogUI.sheet(page, sw, sh, function(w, max_h) return build(books, w, max_h) end, { pop_w = 520, home = true })
        end,
        on_action = function(page, action)
            if action.kind ~= "download" then return end
            page:close()
            catalog:downloadWaiting()
        end,
    }
end

return WaitingSheet
