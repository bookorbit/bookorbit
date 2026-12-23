-- Runs the calling spec again west and east of UTC, for one that reads the
-- server's times, which are in UTC. CI runs in UTC, where a time read as local
-- comes out right by accident. The zones are spelled out so they need no time
-- zone files.

local runShell = require("helpers/run_shell")

local ZONES = { "PST8PDT,M3.2.0,M11.1.0", "IST-5:30" }

return function()
    if os.getenv("BOOKORBIT_SPEC_ZONE") then return end
    for _, zone in ipairs(ZONES) do
        assert(runShell(string.format("TZ='%s' BOOKORBIT_SPEC_ZONE=1 '%s' '%s' >/dev/null", zone, arg[-1], arg[0])),
            arg[0] .. " fails with TZ=" .. zone)
    end
end
