-- LuaSec verifies the chain with "peer" but leaves server identity to the caller.
local Tls = {}

local function canonicalIp(host)
    if not host:find(":", 1, true) then return host end
    if host:find("[^%x:.]") then return nil end
    -- Only numeric IPv6 literals reach getaddrinfo. Compare compressed and
    -- expanded spellings without resolving a DNS name into an IP identity.
    local addresses = require("socket").dns.getaddrinfo(host)
    for _, address in ipairs(addresses or {}) do
        if address.family == "inet6" then return address.addr end
    end
end

local function matchesIdentity(cert, host, is_ip)
    local names = cert and (cert:extensions() or {})["2.5.29.17"]
    if not names then return false end
    if is_ip then
        local ip = canonicalIp(host)
        if not ip then return false end
        for _, candidate in ipairs(names.iPAddress or {}) do
            if ip == canonicalIp(candidate) then return true end
        end
    else
        local suffix = host:match("^[^.]+%.(.+%..+)$")
        for _, candidate in ipairs(names.dNSName or {}) do
            local name = candidate:lower():gsub("%.$", "")
            if name == host or (suffix and name == "*." .. suffix) then return true end
        end
    end
    return false
end

local function handshake(conn, host, verify)
    local is_ip = host:find(":", 1, true) or host:match("^%d+%.%d+%.%d+%.%d+$")
    local ssl = require("ssl")
    local cafile
    if verify then
        if type(ssl.get_system_ca) == "function" then
            cafile = ssl.get_system_ca()
            if type(cafile) ~= "string" or cafile == "" then return nil, "tls_verification_failed" end
        else
            -- Older KOReader builds ship the bundle without the discovery API.
            cafile = "data/ca-bundle.crt"
        end
    end
    local tls, err = ssl.wrap(conn.sock, {
        protocol = "any",
        options = { "all", "no_sslv2", "no_sslv3", "no_tlsv1" },
        verify = verify and "peer" or "none",
        cafile = cafile,
        mode = "client",
    })
    if not tls then return nil, err end
    conn.sock = tls
    if not verify or not is_ip then tls:sni(host) end
    tls:settimeout(require("ssl.https").TIMEOUT)
    local ok, handshake_err = tls:dohandshake()
    if not ok then return nil, handshake_err end
    if verify and not matchesIdentity(tls:getpeercertificate(), host, is_ip) then
        return nil, "tls_verification_failed"
    end
    for name, method in pairs(getmetatable(tls).__index) do
        if type(method) == "function" then
            conn[name] = function(_, ...)
                return method(tls, ...)
            end
        end
    end
    return 1
end

function Tls.wrap(conn, host, verify)
    if verify then host = host:lower():gsub("%.$", "") end
    local ok, connected, err = pcall(handshake, conn, host, verify)
    if ok and connected then return 1 end
    local reason = tostring(err or connected)
    if not verify then return nil, reason end
    if reason == "timeout" or reason == "wantread" or reason == "wantwrite" then return nil, "timeout" end
    if reason == "closed" then return nil, "closed" end
    return nil, "tls_verification_failed"
end

return Tls
