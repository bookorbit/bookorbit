local url = {
    parse = function(value)
        local scheme, rest = value:match("^(%w+)://(.+)$")
        if not scheme then return nil end
        local credentials = rest:match("^([^@]+)@")
        if credentials then rest = rest:sub(#credentials + 2) end
        local host, port = rest:match("^([^:]+):(%d+)$")
        return {
            scheme = scheme,
            host = host,
            port = port,
            user = credentials and credentials:match("^([^:]+):"),
            password = credentials and credentials:match(":(.+)$"),
        }
    end,
    unescape = function(value) return value end,
}
local mime = { b64 = function() return "encoded-credentials" end }

local response
local raw
local tls
local options
local names
local handshake_error
local missing_bundle = false
package.loaded["socket"] = {
    tcp = function()
        raw = { sent = "", position = 1 }
        function raw:settimeout(value)
            self.timeout = value
            return 1
        end
        function raw:connect(host, port)
            self.host, self.port = host, port
            return 1
        end
        function raw:send(value)
            self.sent = self.sent .. value
            return #value
        end
        function raw:receive()
            if self.position > #response then return nil, "closed" end
            local char = response:sub(self.position, self.position)
            self.position = self.position + 1
            return char
        end
        function raw:close() return 1 end
        return raw
    end,
}
package.loaded["socket.url"] = url
package.loaded["mime"] = mime
package.loaded["ssl.https"] = { TIMEOUT = 10 }
package.loaded["ssl"] = {
    wrap = function(_, params)
        options = params
        if missing_bundle then return nil, "missing CA bundle" end
        tls = setmetatable({}, { __index = {
            sni = function(self, host) self.host = host end,
            settimeout = function(self, value) self.timeout = value end,
            dohandshake = function()
                if handshake_error then return nil, handshake_error end
                return 1
            end,
            getpeercertificate = function()
                return { extensions = function() return { ["2.5.29.17"] = names } end }
            end,
            send = function() return 1 end,
            receive = function() return "ok" end,
            close = function() return 1 end,
        } })
        return tls
    end,
}

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;" .. package.path
local Proxy = require("bookorbit_proxy")

local function assertEqual(actual, expected, label)
    if actual ~= expected then error(label .. ": expected " .. tostring(expected) .. ", got " .. tostring(actual)) end
end

response = "HTTP/1.1 200 Connection Established\r\nProxy-Agent: test\r\n\r\n"
local conn = Proxy.connectSocket("http://reader:password@127.0.0.1:3128")()
conn:settimeout(10)
assertEqual(conn:connect("books.example", 443), 1, "CONNECT succeeds")
assertEqual(raw.host, "127.0.0.1", "connects to proxy host")
assertEqual(raw.port, 3128, "connects to proxy port")
assertEqual(raw.sent:match("^CONNECT books%.example:443 HTTP/1%.1"),
    "CONNECT books.example:443 HTTP/1.1", "sends tunnel request")
assertEqual(raw.sent:find("Proxy-Authorization: Basic ", 1, true) ~= nil, true,
    "sends proxy credentials only in tunnel request")
assertEqual(raw.sent:find("x-auth-key", 1, true), nil, "never sends BookOrbit credentials in CONNECT")
assertEqual(tls.host, "books.example", "uses target host for TLS SNI")
assertEqual(tls.timeout, 10, "sets TLS timeout")
assertEqual(conn:receive(), "ok", "forwards socket methods to TLS")

assertEqual(options.verify, "none", "preserves KOReader defaults without custom headers")

local proxy = "http://127.0.0.1:3128"
local function verified(host, via, expected)
    local client = Proxy.connectSocket(via, true)()
    local ok, reason = client:connect(host, 443)
    assertEqual(options.verify, "peer", "check the server chain")
    assertEqual(options.cafile, "data/ca-bundle.crt", "use KOReader's trust store")
    if expected then
        assertEqual(ok, 1, "accept a matching certificate for " .. host)
    else
        assertEqual(ok, nil, "reject an unverified server " .. host)
        assertEqual(reason, "tls_verification_failed", "stable certificate error")
        assertEqual(client.send, nil, "do not expose send before verification")
    end
end

for _, via in ipairs({ false, proxy }) do
    names = { dNSName = { "Books.Example", "*.test.example" } }
    verified("books.example", via, true)
    assertEqual(tls.host, "books.example", "SNI names the server")
    verified("reader.test.example", via, true)
    verified("a.b.test.example", via, false)
    verified("other.example", via, false)
    handshake_error = "untrusted peer"
    verified("books.example", via, false)
    for _, reason in ipairs({ "timeout", "wantread", "wantwrite", "closed" }) do
        handshake_error = reason
        local client = Proxy.connectSocket(via, true)()
        local ok, err = client:connect("books.example", 443)
        assertEqual(ok, nil, "transport errors stop the handshake")
        assertEqual(err, reason == "closed" and "closed" or "timeout", "preserve network error")
        assertEqual(client.send, nil, "a failed handshake never enables send")
    end
    handshake_error = nil
    local ssl = package.loaded["ssl"]
    ssl.get_system_ca = function() return "system/ca.pem" end
    local discovered = Proxy.connectSocket(via, true)()
    assertEqual(discovered:connect("books.example", 443), 1, "use the resolved system bundle")
    assertEqual(options.cafile, "system/ca.pem", "honor KOReader CA discovery")
    assertEqual(options.verify, "peer", "keep verification mandatory")
    ssl.get_system_ca = function() return nil, "no bundle" end
    local missing = Proxy.connectSocket(via, true)()
    local ok, reason = missing:connect("books.example", 443)
    assertEqual(ok, nil, "no connection without a trust store")
    assertEqual(reason, "tls_verification_failed", "report missing trust store")
    assertEqual(missing.send, nil, "never send when discovery fails")
    ssl.get_system_ca = nil
    missing_bundle = true
    verified("books.example", via, false)
    missing_bundle = false
    names = nil
    verified("books.example", via, false)
    names = { dNSName = { "192.0.2.1" }, iPAddress = { "192.0.2.2" } }
    verified("192.0.2.1", via, false)
    verified("192.0.2.2", via, true)
    assertEqual(tls.host, nil, "IP literals omit SNI")
end
package.loaded["socket"].dns = {
    getaddrinfo = function(host)
        return { { family = "inet6", addr = host == "2001:db8:0:0:0:0:0:1" and "2001:db8::1" or host } }
    end,
}
names = { iPAddress = { "2001:db8::1" } }
verified("[2001:db8:0:0:0:0:0:1]", proxy, true)
verified("[2001:db8::2]", proxy, false)

response = "HTTP/1.1 407 Proxy Authentication Required\r\n\r\n"
conn = Proxy.connectSocket("http://127.0.0.1:3128")()
local success, err = conn:connect("books.example", 443)
assertEqual(success, nil, "rejects failed CONNECT")
assertEqual(err, "proxy_connect_failed", "reports failed CONNECT")
assertEqual(raw.sent:find("Proxy-Authorization", 1, true), nil,
    "does not invent a proxy authorization header")

response = "HTTP/1.1 200 Connection Established\r\nX-Large: " .. string.rep("x", 8192)
conn = Proxy.connectSocket("http://127.0.0.1:3128")()
success, err = conn:connect("books.example", 443)
assertEqual(success, nil, "rejects oversized proxy response")
assertEqual(err, "proxy_response_too_large", "bounds proxy headers")

print("bookorbit_proxy_test.lua: ok")
