local lfs = require("libs/libkoreader-lfs")

local Tls = {}

local CA_BUNDLE_PATHS = {
    "data/ca-bundle.crt",
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/ca-bundle.pem",
    "/etc/pki/tls/cacert.pem",
    "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
    "/etc/ssl/cert.pem",
}

local function fileExists(path)
    return lfs.attributes(path, "mode") == "file"
end

local function caFile(ssl)
    if type(ssl.get_system_ca) == "function" then
        local ok, cafile = pcall(ssl.get_system_ca)
        if ok and type(cafile) == "string" and cafile ~= "" then return cafile end
    end
    for _, path in ipairs(CA_BUNDLE_PATHS) do
        if fileExists(path) then return path end
    end
    return nil
end

-- Whether HTTPS verification is available on this device.
function Tls.canVerify()
    local ok, ssl = pcall(require, "ssl")
    if not ok or type(ssl.wrap) ~= "function" then return false end
    return caFile(ssl) ~= nil
end

local function hostnameMatches(hostname, pattern)
    hostname = tostring(hostname or ""):lower():gsub("%.$", "")
    pattern = tostring(pattern or ""):lower():gsub("%.$", "")
    if pattern:match("^%*%.") then
        local rest = hostname:match("^[^%.]+%.(.+)$")
        return rest ~= nil and rest == pattern:sub(3)
    end
    return pattern == hostname
end

local function isIpLiteral(host)
    return host:match("^%d+%.%d+%.%d+%.%d+$") ~= nil or host:find(":", 1, true) ~= nil
end

local function normalizeIp(value)
    local host = tostring(value or ""):lower():match("^%[(.*)%]$") or tostring(value or ""):lower()
    local ok, socket = pcall(require, "socket")
    if ok and type(socket) == "table" and type(socket.dns) == "table"
            and type(socket.dns.toip) == "function" then
        local resolved_ok, resolved = pcall(socket.dns.toip, host)
        if resolved_ok and type(resolved) == "string" then return resolved:lower() end
    end
    return host
end

local function certMatchesHostname(cert, hostname)
    if not cert then return false end
    local ok, matches = pcall(function()
        local ext = (cert:extensions() or {})["2.5.29.17"]
        local dns_names = ext and ext.dNSName or {}
        local ip_addresses = ext and ext.iPAddress or {}
        if isIpLiteral(hostname) then
            local target = normalizeIp(hostname)
            for _, value in ipairs(ip_addresses) do
                if normalizeIp(value) == target then return true end
            end
            return false
        end
        for _, value in ipairs(dns_names) do
            if hostnameMatches(hostname, value) then return true end
        end
        return false
    end)
    return ok and matches == true
end

local function attachMethods(conn, tls)
    local metatable = getmetatable(tls)
    local index = metatable and metatable.__index or {}
    for name, method in pairs(index) do
        if type(method) == "function" then
            conn[name] = function(_, ...)
                return method(conn.sock, ...)
            end
        end
    end
end

function Tls.wrapConnection(conn, host)
    local ssl = require("ssl")
    local cafile = caFile(ssl)
    if not cafile then return nil, "tls_verification_unavailable" end
    local tls_host = tostring(host):match("^%[(.*)%]$") or tostring(host)
    local tls, tls_err = ssl.wrap(conn.sock, {
        protocol = "any",
        options = { "all", "no_sslv2", "no_sslv3", "no_tlsv1" },
        verify = "peer",
        cafile = cafile,
        mode = "client",
    })
    if not tls then return nil, tls_err end
    if not isIpLiteral(tls_host) then tls:sni(tls_host) end
    tls:settimeout(require("ssl.https").TIMEOUT)
    local handshook, handshake_err = tls:dohandshake()
    if not handshook then
        pcall(function() tls:close() end)
        return nil, handshake_err
    end
    if not certMatchesHostname(tls:getpeercertificate(), tls_host) then
        pcall(function() tls:close() end)
        return nil, "hostname_mismatch"
    end
    conn.sock = tls
    attachMethods(conn, tls)
    return 1
end

function Tls.connectSocket()
    return function()
        local socket = require("socket")
        local conn = { sock = assert(socket.tcp()) }
        function conn:settimeout(...)
            return self.sock:settimeout(...)
        end
        function conn:close()
            return self.sock:close()
        end
        function conn:connect(host, port)
            local target_port = tonumber(port)
            if type(host) ~= "string" or host:find("[%c%s]")
                    or not target_port or target_port < 1 or target_port > 65535
                    or target_port ~= math.floor(target_port) then
                return nil, "invalid_https_target"
            end
            local tls_host = host:match("^%[(.*)%]$") or host
            local connected, connect_err = self.sock:connect(tls_host, target_port)
            if not connected then return nil, connect_err end
            local ok, wrap_err = Tls.wrapConnection(conn, tls_host)
            if not ok then
                pcall(function() conn.sock:close() end)
                return nil, wrap_err
            end
            return 1
        end
        return conn
    end
end

return Tls
