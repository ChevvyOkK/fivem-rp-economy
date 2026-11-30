-- Prices live on the server: the client says what it wants to buy, never what it costs.
local PRICES = {
  water = 15,
  sandwich = 30,
  bandage = 75,
}
local MAX_PER_PURCHASE = 10

local function notify(src, text)
  TriggerClientEvent('chat:addMessage', src, { args = { 'Магазин', text } })
end

RegisterCommand('buy', function(source, args)
  -- source 0 is the server console, which has no money or inventory.
  if source == 0 then
    return
  end

  local item = args[1]
  local count = tonumber(args[2] or '1')
  local price = item and PRICES[item]
  if not price or not count or count < 1 or count > MAX_PER_PURCHASE or count % 1 ~= 0 then
    notify(source, ('/buy [water|sandwich|bandage] [1-%d]'):format(MAX_PER_PURCHASE))
    return
  end

  local total = price * count
  -- One export call: the money and the item change in the same database transaction.
  -- The result arrives in the callback as { ok = true } or { ok = false, error = '...' }.
  exports['fivem-rp-economy']:purchase(source, 'cash', total, item, count, function(result)
    if result.ok then
      notify(source, ('Куплено: %s × %d за $%d'):format(item, count, total))
    elseif result.error == 'insufficient_funds' then
      notify(source, ('Не хватает наличных: нужно $%d'):format(total))
    else
      notify(source, 'Покупка не прошла: ' .. result.error)
    end
  end)
end, false)
