package.loaded["document/documentregistry"] = {
    hasProvider = function()
        return true
    end,
}

package.loaded["util"] = {
    fixUtf8 = function(value)
        return value
    end,
}

package.loaded["ffi/util"] = {
    template = function(value)
        return value
    end,
}

package.loaded["gettext"] = function(text)
    return text
end

package.path = "koreader-plugin/bookorbit.koplugin/?.lua;koreader-plugin/spec/?.lua;" .. package.path

local CatalogUtil = require("bookorbit_catalog_util")

local function assertEqual(actual, expected, label)
    if actual ~= expected then
        error(string.format("%s: expected %s, got %s", label, tostring(expected), tostring(actual)))
    end
end

assertEqual(
    CatalogUtil.readingStreakDays({ readingStreak = { currentStreak = 20 } }, 14),
    20,
    "account streak overrides local streak"
)
assertEqual(
    CatalogUtil.readingStreakDays({ readingStreak = { currentStreak = 0 } }, 14),
    0,
    "zero account streak overrides local streak"
)
assertEqual(CatalogUtil.readingStreakDays({}, 14), 14, "missing account streak falls back to local streak")
assertEqual(CatalogUtil.readingStreakDays(nil, nil), 0, "missing streak data falls back to zero")

-- Relative labels pick their bucket from the delta; the stubbed template
-- returns the raw format string, which is enough to prove branch selection.
local now = os.time()
local function iso(timestamp)
    return os.date("!%Y-%m-%dT%H:%M:%S", timestamp) .. ".000Z"
end
assertEqual(CatalogUtil.formatRelativeTime(iso(now - 30), now), "just now", "a fresh timestamp reads as just now")
assertEqual(CatalogUtil.formatRelativeTime(iso(now - 300), now), "%1 min ago", "minutes bucket")
assertEqual(CatalogUtil.formatRelativeTime(iso(now - 7200), now), "%1 h ago", "hours bucket")
assertEqual(CatalogUtil.formatRelativeTime(iso(now - math.floor(1.5 * 86400)), now), "yesterday", "one day reads as yesterday")
assertEqual(CatalogUtil.formatRelativeTime(iso(now - 5 * 86400), now), "%1 days ago", "days bucket")
assertEqual(CatalogUtil.formatRelativeTime(iso(now + 3600), now), "just now", "a future timestamp clamps to just now")
assertEqual(CatalogUtil.formatRelativeTime("not a timestamp", now), nil, "junk yields no label")
assertEqual(CatalogUtil.formatRelativeTime(nil, now), nil, "nil yields no label")

-- The server's times are in UTC, whatever zone the device is in.
assertEqual(CatalogUtil.isoToEpoch(iso(now)), now, "a server time is read as UTC")
assertEqual(CatalogUtil.isoToEpoch(os.date("!%Y-%m-%dT%H:%M:%SZ", now - 86400)), now - 86400, "with or without its milliseconds")
for text, at in pairs({ ["2026-01-01T00:00:00Z"] = 1767225600, ["2026-07-01T12:00:00Z"] = 1782907200, ["2024-02-29T23:59:59Z"] = 1709251199, ["2024-03-01T00:00:00Z"] = 1709251200 }) do
    assertEqual(CatalogUtil.isoToEpoch(text), at, text .. ", whichever side of a clock change today is on")
end
assertEqual(CatalogUtil.isoToEpoch("2026-13-01T00:00:00Z"), nil, "there is no thirteenth month")
assertEqual(CatalogUtil.isoToEpoch("2026-10-14"), nil, "a date alone is not a time")
assertEqual(CatalogUtil.isoToEpoch(12345), nil, "nor is a number")
assertEqual(CatalogUtil.isoToEpoch(nil), nil, "nor is nothing")
require("helpers/other_time_zones")()

print("bookorbit_catalog_streak_test.lua: ok")
