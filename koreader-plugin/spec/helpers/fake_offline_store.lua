-- bookorbit_offline_store without a file: the same calls, kept in memory per
-- account. Values are copied in and out, as writing them to a file does.

local FakeOfflineStore = {}
FakeOfflineStore.__index = FakeOfflineStore

FakeOfflineStore.MAX_OTHER_DETAILS = 80

local accounts = {}

local function copy(value)
    if type(value) ~= "table" then return value end
    local out = {}
    for key, item in pairs(value) do out[key] = copy(item) end
    return out
end

function FakeOfflineStore.new(account)
    if not accounts[account] then
        accounts[account] = setmetatable({ account = account, book = {}, page = {}, queue = {}, values = {}, writes = 0 }, FakeOfflineStore)
    end
    return accounts[account]
end

function FakeOfflineStore.removeAll() accounts = {} end

function FakeOfflineStore:write()
    if self.fails then return false end
    self.writes = self.writes + 1
    return true
end

function FakeOfflineStore:books()
    return copy(self.book)
end

function FakeOfflineStore:putBooks(entries, gone, now)
    if not self:write() then return false end
    for _, entry in ipairs(entries or {}) do self.book[entry.id] = { entry = copy(entry), fetched_at = now or os.time() } end
    for _, id in ipairs(gone or {}) do
        self.book[id] = nil
        for _, pages in pairs(self.page) do pages[id] = nil end
    end
    return true
end

function FakeOfflineStore:keepBooks(on_device)
    local dropped = 0
    for id in pairs(copy(self.book)) do
        if not on_device[id] then
            self.book[id] = nil
            dropped = dropped + 1
        end
    end
    return dropped
end

function FakeOfflineStore:detail(id, delivery)
    return copy((self.page[delivery] or {})[id])
end

function FakeOfflineStore:detailVersions(delivery)
    local out = {}
    for id, detail in pairs(self.page[delivery] or {}) do out[id] = tostring(detail.updatedAt or "") end
    return out
end

function FakeOfflineStore:putDetails(details, delivery)
    if not self:write() then return false end
    self.page[delivery] = self.page[delivery] or {}
    for _, detail in ipairs(details) do self.page[delivery][detail.id] = copy(detail) end
    return true
end

function FakeOfflineStore:waiting()
    return copy(self.queue)
end

function FakeOfflineStore:addWaiting(entry)
    if not self:write() then return false end
    self:removeWaiting({ entry.id })
    table.insert(self.queue, copy(entry))
    return true
end

function FakeOfflineStore:removeWaiting(ids)
    local drop = {}
    for _, id in ipairs(ids) do drop[id] = true end
    for i = #self.queue, 1, -1 do
        if drop[self.queue[i].id] then table.remove(self.queue, i) end
    end
    return true
end

function FakeOfflineStore:meta(key)
    return copy(self.values[key])
end

function FakeOfflineStore:setMeta(key, value)
    if not self:write() then return false end
    self.values[key] = copy(value)
    return true
end

return FakeOfflineStore
