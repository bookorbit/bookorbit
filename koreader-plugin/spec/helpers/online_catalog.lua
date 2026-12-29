-- What a catalog with a working connection answers to the questions
-- bookorbit_catalog_offline adds to it, for specs about something else. A spec
-- where the connection matters installs the real mixin: see offline_catalog.lua.

return function(catalog)
    function catalog:isOffline() return false end
    function catalog:showsOffline() return false end
    function catalog:noteUnreachable() return false end
    function catalog:askOrAnswer(ask) return self:runConnected(ask) end
    function catalog:requestFailed(err, _opts, _answer, retry)
        if err ~= "cancelled" then self:showRetry(err, retry) end
    end
    return catalog
end
