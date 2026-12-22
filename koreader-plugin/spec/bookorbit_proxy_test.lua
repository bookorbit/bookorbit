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
local ca_available = true
local fallback_ca_available = false
local hostname_matches = true
local cert_cn_override
local cert_extensions = { ["2.5.29.17"] = { dNSName = { "books.example" } } }
local cert_requests = 0
local last_tls_params
package.loaded["libs/libkoreader-lfs"] = {
    attributes = function(path, attribute)
        if path == "/etc/ssl/certs/ca-certificates.crt" and fallback_ca_available then
            return attribute == "mode" and "file" or { mode = "file" }
        end
        return nil
    end,
}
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
    get_system_ca = function()
        return ca_available and "/test/ca-bundle.crt" or nil
    end,
    wrap = function(_, params)
        last_tls_params = params
        tls = setmetatable({}, { __index = {
            sni = function(self, host) self.host = host end,
            settimeout = function(self, value) self.timeout = value end,
            dohandshake = function() return 1 end,
            getpeercertificate = function()
                cert_requests = cert_requests + 1
                return {
                    subject = function()
                        local value = cert_cn_override or (hostname_matches and "books.example" or "other.example")
                        return { { name = "commonName", value = value } }
                    end,
                    extensions = function() return cert_extensions end,
                }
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
local Tls = require("bookorbit_tls")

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

ca_available = true
cert_requests = 0
response = "HTTP/1.1 200 Connection Established\r\n\r\n"
assertEqual(Tls.canVerify(), true, "verification is available with a CA bundle")
conn = Proxy.connectSocket("http://127.0.0.1:3128")()
assertEqual(conn:connect("books.example", 443), 1, "verified CONNECT succeeds")
assertEqual(last_tls_params.verify, "peer", "proxied TLS verifies the certificate chain")
assertEqual(last_tls_params.cafile, "/test/ca-bundle.crt", "proxied TLS uses KOReader's CA bundle")
assertEqual(cert_requests, 1, "proxied TLS checks the certificate hostname")

local direct = Tls.connectSocket()()
assertEqual(direct:connect("books.example", 443), 1, "direct verified TLS connects")
assertEqual(last_tls_params.verify, "peer", "direct TLS verifies the certificate chain")

hostname_matches = false
cert_extensions = { ["2.5.29.17"] = { dNSName = { "other.example" } } }
conn = Proxy.connectSocket("http://127.0.0.1:3128")()
success, err = conn:connect("books.example", 443)
assertEqual(success, nil, "hostname mismatch rejects the connection")
assertEqual(err, "hostname_mismatch", "hostname mismatch reports why")
hostname_matches = true
cert_extensions = { ["2.5.29.17"] = { dNSName = { "books.example" } } }

-- IP literals accept matching IP subject alternative names for IPv4 and IPv6.
cert_extensions = { ["2.5.29.17"] = { iPAddress = { "127.0.0.1", "::1" } } }
hostname_matches = false
for _, ip in ipairs({ "127.0.0.1", "::1" }) do
    local direct = Tls.connectSocket()()
    assertEqual(direct:connect(ip, 443), 1, "direct TLS accepts matching IP SAN " .. ip)
    assertEqual(tls.host, nil, "IP connections do not send an SNI hostname")
end
local proxied = Proxy.connectSocket("http://127.0.0.1:3128")()
assertEqual(proxied:connect("127.0.0.1", 443), 1, "proxied TLS accepts matching IP SAN")
local wrong_ip = Tls.connectSocket()()
success, err = wrong_ip:connect("192.0.2.1", 443)
assertEqual(success, nil, "unmatched IP SAN is rejected")
assertEqual(err, "hostname_mismatch", "unmatched IP SAN reports hostname mismatch")
cert_extensions = {}
hostname_matches = true
cert_cn_override = "127.0.0.1"
local ip_cn_only = Tls.connectSocket()()
success, err = ip_cn_only:connect("127.0.0.1", 443)
assertEqual(success, nil, "an IP host requires an IP SAN, not a matching Common Name")
assertEqual(err, "hostname_mismatch", "a CN-only IP certificate reports hostname mismatch")
cert_cn_override = "books.example"
local dns_cn_only = Tls.connectSocket()()
success, err = dns_cn_only:connect("books.example", 443)
assertEqual(success, nil, "a DNS host requires a DNS SAN, not a matching Common Name")
assertEqual(err, "hostname_mismatch", "a CN-only DNS certificate reports hostname mismatch")
cert_cn_override = nil
cert_extensions = { ["2.5.29.17"] = { dNSName = { "books.example" } } }

ca_available = false
assertEqual(Tls.canVerify(), false, "verification is unavailable without a CA bundle")
conn = Proxy.connectSocket("http://127.0.0.1:3128")()
success, err = conn:connect("books.example", 443)
assertEqual(success, nil, "connections without CA verification are rejected")
assertEqual(err, "tls_verification_unavailable", "missing CA verification reports why")

fallback_ca_available = true
assertEqual(Tls.canVerify(), true, "a fallback CA bundle is found when get_system_ca is nil")
conn = Proxy.connectSocket("http://127.0.0.1:3128")()
assertEqual(conn:connect("books.example", 443), 1, "fallback CA bundle allows verified connections")
fallback_ca_available = false

print("bookorbit_proxy_test.lua: ok")
