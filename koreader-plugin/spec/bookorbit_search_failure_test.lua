-- A search asks the server three times. One that the server refuses stops where
-- it failed and offers a retry; one it does not answer is answered from the books
-- on this device, unless the reader asked for the server.

package.path = "koreader-plugin/spec/?.lua;koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path
package.loaded["gettext"] = function(text) return text end
package.loaded["ffi/util"] = { template = function(text, value) return (text:gsub("%%1", value or "")) end }
package.loaded["document/documentregistry"] = {}
package.loaded["util"] = { trim = function(text) return text:match("^%s*(.-)%s*$") end }
for _, name in ipairs({ "device", "ui/widget/infomessage", "ui/uimanager",
    "datetime", "logger", "bookorbit_board_data", "bookorbit_board_metrics",
    "bookorbit_capabilities", "bookorbit_list_data",
    "bookorbit_list_pages", "bookorbit_list_view" }) do package.loaded[name] = {} end
local connected = true
package.loaded["ui/network/manager"] = { isConnected = function() return connected end }
local Lists = require("bookorbit_catalog_lists")
local installOffline = require("helpers/offline_catalog")
local function run(failed_stage, failure, opts)
    opts = opts or {}
    local seen = { calls = 0, connections = 0, retries = {}, offline = {} }
    local catalog = installOffline(setmetatable({ client = {} }, { __index = Lists }))
    seen.catalog = catalog
    function catalog:recordRecentSearch() end
    function catalog:runConnected(fn)
        seen.connections = seen.connections + 1
        fn()
    end
    function catalog:withLoading(_, fn) fn() end
    function catalog:listEnsureCapabilities() end
    function catalog:listsSupported() return true end
    function catalog.client:catalogSection() return { items = opts.populated and { { id = 1 } } or {} } end
    function catalog.client:catalogBooks() return { items = opts.populated and { { id = 2, title = "Book" } } or {}, total = opts.populated and 5 or 0 } end
    function catalog:fetch(_, fn)
        seen.calls = seen.calls + 1
        if seen.calls == failed_stage then return nil, failure end
        return fn()
    end
    function catalog:showRetry(err, retry) table.insert(seen.retries, { err = err, retry = retry }) end
    function catalog:showOfflineSearch(q, search_opts) table.insert(seen.offline, { q = q, opts = search_opts }) end
    function catalog:switchTo(_, _, context, push) seen.switched = { context = context, push = push } end
    catalog:listSearch(" query ", { replace = true, scope = "books", connect = opts.connect })
    return seen
end
for stage = 1, 3 do
    for _, err in ipairs({ 401, 403, 404, 429, 500 }) do
        local seen = run(stage, err)
        assert(seen.calls == stage and seen.switched == nil, "a refused search stage must stop without replacing the current page")
        assert(#seen.retries == 1 and seen.retries[1].err == err and type(seen.retries[1].retry) == "function", "failure must retain its error and offer retry")
        assert(#seen.offline == 0, "a server that answered must not be hidden behind this device's books")
        assert(not seen.catalog:isOffline(), "a refusal does not make the server unreachable")
    end
    for _, err in ipairs({ 502, 503, 504, 520, "timeout", "invalid_json" }) do
        local seen = run(stage, err)
        assert(seen.calls == stage and seen.switched == nil, "an unanswered search stage must stop there")
        assert(#seen.retries == 0, "an unreachable server is not worth a retry message")
        assert(#seen.offline == 1 and seen.offline[1].q == "query", "this device answers the same search instead")
        assert(seen.offline[1].opts.replace == true and seen.offline[1].opts.scope == "books", "in the same place and scope")
        assert(seen.catalog:isOffline(), "and the next page does not wait for the server again")

        seen = run(stage, err, { connect = true })
        assert(#seen.offline == 0 and #seen.retries == 1 and seen.retries[1].err == err, "a reader who asked for the server is told it did not answer")
    end
    local seen = run(stage, "cancelled")
    assert(seen.calls == stage and #seen.retries == 0 and #seen.offline == 0 and seen.switched == nil,
        "cancelled stage must stop without retry, answer or late navigation")
end
for _, populated in ipairs({ false, true }) do
    local seen = run(nil, nil, { populated = populated })
    assert(seen.calls == 3 and #seen.retries == 0 and seen.switched, "successful search must finish all stages")
    assert(seen.switched.context.query == "query" and seen.switched.context.scope == "books" and seen.switched.push == false, "successful retry must preserve query, scope and replacement behavior")
    assert(seen.switched.context.results.books_total == (populated and 5 or 0), "successful empty and populated totals must come from the server")
    assert(seen.switched.context.answered_here == nil, "a page from the server is not marked as this device's")
end

connected = false
local seen = run()
assert(seen.connections == 0 and seen.calls == 0 and #seen.offline == 1, "without a connection this device answers and none is asked for")
seen = run(nil, nil, { connect = true })
assert(seen.connections == 1 and #seen.offline == 0 and seen.switched, "the Offline button is what asks for one")
print("bookorbit_search_failure_test.lua: ok")
