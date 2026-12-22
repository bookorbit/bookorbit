local mock_http_body = "{}"
local mock_http_code = 200
local request_ran_in_subprocess = false
local in_subprocess = false
local encoded_subprocess_result

package.loaded["logger"] = {
    dbg = function() end,
    warn = function() end,
}

package.loaded["datastorage"] = { getSettingsDir = function() return "/tmp/bookorbit-headers-test" end }

package.loaded["util"] = {
    trim = function(value)
        return tostring(value or ""):match("^%s*(.-)%s*$")
    end,
    fixUtf8 = function(value)
        return value
    end,
    urlEncode = function(value)
        return tostring(value)
    end,
    removeFile = function() end,
}

package.loaded["socketutil"] = {
    LARGE_BLOCK_TIMEOUT = 1,
    LARGE_TOTAL_TIMEOUT = 1,
    FILE_BLOCK_TIMEOUT = 1,
    FILE_TOTAL_TIMEOUT = 1,
    set_timeout = function() end,
    reset_timeout = function() end,
}

package.loaded["socket"] = {
    skip = function(n, ...)
        local values = { ... }
        local shifted = {}
        for index = n + 1, #values do
            table.insert(shifted, values[index])
        end
        return unpack(shifted)
    end,
}

package.loaded["ltn12"] = {
    sink = {
        table = function(target)
            return function(chunk)
                if chunk then table.insert(target, chunk) end
                return 1
            end
        end,
        file = function(file)
            return function(chunk)
                if chunk then file:write(chunk) else file:close() end
                return 1
            end
        end,
    },
    source = {
        string = function(value)
            local pending = value
            return function()
                local chunk = pending
                pending = nil
                return chunk
            end
        end,
    },
}

local last_request_url
local last_request_headers
local last_request_proxy
local last_global_proxy
local mock_http_error = false
local mock_http_queue
local request_history = {}
local request_count = 0
package.loaded["socket.http"] = {
    request = function(request)
        last_global_proxy = package.loaded["socket.http"].PROXY
        if mock_http_error then error("simulated transport failure") end
        request_count = request_count + 1
        request_ran_in_subprocess = in_subprocess
        last_request_url = request.url
        last_request_headers = request.headers
        last_request_proxy = request.proxy
        table.insert(request_history, {
            url = request.url,
            proxy = request.proxy,
            global_proxy = last_global_proxy,
            redirect = request.redirect,
            create = request.create,
        })
        if mock_http_queue then
            local response = table.remove(mock_http_queue, 1)
            if response.body then request.sink(response.body) end
            return 1, response.code, response.headers or {}, "HTTP " .. tostring(response.code)
        end
        if mock_http_body then
            request.sink(mock_http_body)
        end
        return 1, mock_http_code, {}, "HTTP " .. tostring(mock_http_code)
    end,
}

local rapidjson_null = {}
local last_encoded_value
package.loaded["rapidjson"] = {
    null = rapidjson_null,
    encode = function(value)
        if type(value) == "table"
                and (value.body ~= nil or value.err ~= nil or value.errbody ~= nil) then
            encoded_subprocess_result = value
            return "__subprocess_result__"
        end
        last_encoded_value = value
        return "{}"
    end,
    decode = function(raw)
        if raw == "{}" then return {} end
        if raw == "__subprocess_result__" then return encoded_subprocess_result end
        if raw == "{\"ok\":true}" then return { ok = true } end
        if raw == "{\"value\":null}" then return { value = rapidjson_null } end
        if raw == "null" then return rapidjson_null end
        return nil, "parse error"
    end,
}

package.loaded["libs/libkoreader-lfs"] = { attributes = function() return nil end }

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path

local BookOrbitApi = require("bookorbit_api")

local HeadersFile = require("bookorbit_headers_file")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)))
    end
end

assertEqual(HeadersFile.path(), "/tmp/bookorbit-headers-test/bookorbit_headers.txt", "file lives in the settings folder")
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

assertEqual(#HeadersFile.parse("no colon here\n"), 0, "a line without a colon is ignored")
assertEqual(#HeadersFile.parse("x-auth-user: sneaky\n"), 0, "a BookOrbit-managed header is rejected")
assertEqual(#HeadersFile.parse("Bad Name: value\n"), 0, "an invalid header name is rejected")
assertEqual(#HeadersFile.parse(": value\n"), 0, "an empty header name is rejected")

local merged = HeadersFile.merge(
    { ["cf-access-client-id"] = "old", ["X-Custom"] = "kept" },
    { { name = "CF-Access-Client-Id", value = "new" } })
assertEqual(merged["CF-Access-Client-Id"], "new", "file header replaces a saved header")
assertEqual(merged["cf-access-client-id"], nil, "the old casing is removed")
assertEqual(merged["X-Custom"], "kept", "unrelated saved headers stay")

local path = "/tmp/bookorbit_headers_spec.txt"
local f = assert(io.open(path, "w"))
f:write("CF-Access-Client-Id: from-file\n")
f:close()
local loaded = HeadersFile.load(path)
assertEqual(#loaded, 1, "load reads the file")
assertEqual(loaded[1].value, "from-file", "load keeps the value")
os.remove(path)
assertEqual(#HeadersFile.load(path), 0, "a missing file gives no headers")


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
