package.loaded["logger"] = {}
package.loaded["datastorage"] = { getSettingsDir = function() return "settings" end }
package.loaded["util"] = { trim = function(value) return value:match("^%s*(.-)%s*$") end }
for _, name in ipairs({ "socketutil", "socket", "ltn12", "socket.http", "rapidjson" }) do
    package.loaded[name] = {}
end
local mode = "file"
package.loaded["libs/libkoreader-lfs"] = { symlinkattributes = function() return mode end }

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path

local HeadersFile = require("bookorbit_headers_file")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)))
    end
end

assertEqual(HeadersFile.path(), "settings/bookorbit_headers.txt", "file lives in the settings folder")
assertEqual(HeadersFile.serverUrl("# Server: https://books.example.com/\nX-A: 1\n"),
    "https://books.example.com/api/v1", "a server directive names the destination")
assertEqual(HeadersFile.serverUrl("X-A: 1\n"), nil, "a file without a server directive has no destination")
assertEqual(HeadersFile.serverUrl("# Server: https://a.example/\n# Server: https://b.example/\n"), nil,
    "a file with two server directives is rejected")
assertEqual(HeadersFile.serverUrl("# Server: not a url\n# Server: https://a.example/\n"), nil,
    "an invalid server directive rejects the whole file")
assertEqual(HeadersFile.serverUrl("# Server:\n# Server: https://a.example/\n"), nil,
    "a blank server directive rejects the whole file")
assertEqual(HeadersFile.serverUrl("# Server: http://a.example/\n"), nil,
    "an HTTP server directive is rejected")

local parsed = HeadersFile.parse("# comment\r\n\n  CF-Access-Client-Id :  id-1  \r\nCF-Access-Client-Secret: secret\n")
assertEqual(#parsed, 2, "comments and blank lines are skipped")
assertEqual(parsed[1].name, "CF-Access-Client-Id", "header name is trimmed")
assertEqual(parsed[1].value, "id-1", "header value is trimmed")
assertEqual(parsed[2].name, "CF-Access-Client-Secret", "second header is read")

for _, invalid in ipairs({
    "no colon here", "x-auth-user: sneaky", "Bad Name: value", ": value",
    "X-A: 1\nx-a: 2", "X-A: 1\v", "CF-Access-Client-Id: new", "P-Access-Token: new",
}) do
    assertEqual(HeadersFile.parse("X-Valid: keep\n" .. invalid .. "\n"), nil, "one invalid line rejects the import")
end
local lines = {}
for i = 1, 32 do lines[i] = "X-" .. i .. ": value" end
assertEqual(#HeadersFile.parse(table.concat(lines, "\n")), 32, "accepts 32 headers")
assertEqual(HeadersFile.parse(table.concat(lines, "\n") .. "\nX-33: value"), nil, "rejects 33 headers")

local merged = HeadersFile.merge(
    { ["cf-access-client-id"] = "old", ["X-Custom"] = "kept" },
    { { name = "CF-Access-Client-Id", value = "new" } })
assertEqual(merged["CF-Access-Client-Id"], "new", "file header replaces a saved header")
assertEqual(merged["cf-access-client-id"], nil, "the old casing is removed")
assertEqual(merged["X-Custom"], "kept", "unrelated saved headers stay")

local path = os.tmpname()
local function writeBytes(n)
    local file = assert(io.open(path, "wb"))
    file:write(string.rep("a", n))
    file:close()
end
writeBytes(16384)
assertEqual(#HeadersFile.readText(path), 16384, "accepts 16 KiB")
mode = "link"
assertEqual(HeadersFile.readText(path), nil, "does not follow symlinks")
mode = "file"
writeBytes(16385)
local text, err = HeadersFile.readText(path)
assertEqual(text, nil, "rejects an oversized file")
assertEqual(err, "invalid", "oversized files are not mistaken for missing files")
os.remove(path)
mode = nil
assertEqual(HeadersFile.readText(path), nil, "a missing file gives no headers")

-- Gate detection: a complete pair is that gate, anything incomplete stays custom.
local gate, partials = HeadersFile.gateOf(nil)
assertEqual(gate, "none", "no headers means no gate")
assertEqual(#partials, 0, "no headers has no warning")

gate, partials = HeadersFile.gateOf({ ["CF-Access-Client-Id"] = "id", ["CF-Access-Client-Secret"] = "sec" })
assertEqual(gate, "cloudflare", "the full Cloudflare pair is Cloudflare")
assertEqual(#partials, 0, "a complete pair has no warning")

gate, partials = HeadersFile.gateOf({ ["p-access-token-id"] = "id", ["P-Access-Token"] = "tok" })
assertEqual(gate, "pangolin", "the full Pangolin pair is Pangolin regardless of case")

gate, partials = HeadersFile.gateOf({ ["CF-Access-Client-Id"] = "id", ["CF-Access-Client-Secret"] = "sec", ["X-Custom"] = "v" })
assertEqual(gate, "headers", "extra headers make it custom")
assertEqual(#partials, 0, "a complete pair with extras needs no warning")

gate, partials = HeadersFile.gateOf({ ["CF-Access-Client-Id"] = "id" })
assertEqual(gate, "headers", "a lone Cloudflare header is custom")
assertEqual(#partials, 1, "a lone Cloudflare header warns")
assertEqual(partials[1].present, "CF-Access-Client-Id", "warning names the header that is set")
assertEqual(partials[1].missing, "CF-Access-Client-Secret", "warning names the header that is missing")

gate, partials = HeadersFile.gateOf({ ["CF-Access-Client-Id"] = "id", ["P-Access-Token"] = "tok" })
assertEqual(gate, "headers", "mixed gates stay custom")
assertEqual(#partials, 2, "each incomplete pair warns")

print("bookorbit_headers_file_test.lua: ok")
