import {
  ACCOUNTS,
  EVENTS,
  ITEMS,
  MAX_AMOUNT,
  MAX_ITEM_COUNT,
  NEARBY_DISTANCE,
  type Account,
} from '../../shared/catalog';
import { describePlayer, onNetGuarded, registerPlayerCommand } from '../core/guard';
import { parseCount } from '../core/validation';
import type { EconomyError, EconomyService, Result } from './economy.service';

const ERROR_TEXT: Record<EconomyError, string> = {
  not_loaded: 'Игрок не найден или ещё загружается',
  invalid_amount: `Сумма должна быть от $1 до $${MAX_AMOUNT}`,
  invalid_item: 'Такого предмета нет',
  invalid_count: `Количество: от 1 до ${MAX_ITEM_COUNT}`,
  invalid_reason: 'Некорректная причина операции',
  invalid_account: 'Счёт должен быть cash или bank',
  self: 'Нельзя самому себе',
  insufficient_funds: 'Недостаточно денег',
  not_enough_items: 'Недостаточно предметов',
  item_limit: `У получателя будет больше ${MAX_ITEM_COUNT} таких предметов`,
};

const COMMAND_RATE = { limit: 5, windowMs: 5000 };
const MAX_SERVER_ID = 65535;

function notify(src: number, text: string): void {
  emitNet('chat:addMessage', src, { args: ['Экономика', text] });
}

function isOnline(src: number): boolean {
  return getPlayers().includes(String(src));
}

// Server-side positions (OneSync): the client's word about who is nearby is never used.
function areNearby(a: number, b: number): boolean {
  const [ax = 0, ay = 0, az = 0] = GetEntityCoords(GetPlayerPed(String(a)));
  const [bx = 0, by = 0, bz = 0] = GetEntityCoords(GetPlayerPed(String(b)));
  return Math.hypot(ax - bx, ay - by, az - bz) <= NEARBY_DISTANCE;
}

export function registerEconomy(economy: EconomyService): void {
  async function pushBalance(src: number): Promise<void> {
    const result = await economy.balance(src);
    // To the owner only: a broadcast state bag would show everyone's money to every client.
    if (result.ok) emitNet(EVENTS.balance, src, result.value.cash, result.value.bank);
  }

  async function join(src: number): Promise<void> {
    const license = GetPlayerIdentifierByType(String(src), 'license');
    if (!license) {
      DropPlayer(String(src), 'Не удалось определить Rockstar license');
      return;
    }
    const balance = await economy.join(src, license, GetPlayerName(String(src)));
    emitNet(EVENTS.balance, src, balance.cash, balance.bank);
  }

  on('playerJoining', () => {
    const src = source;
    join(src).catch((err: unknown) => console.error(`[economy] join of ${describePlayer(src)} failed`, err));
  });

  on('playerDropped', () => economy.leave(source));

  // A resource restart doesn't fire playerJoining for players already on the server.
  for (const id of getPlayers()) {
    join(Number(id)).catch((err: unknown) => console.error(`[economy] reload of player ${id} failed`, err));
  }

  onNetGuarded(EVENTS.requestBalance, { args: [], rateLimit: { limit: 3, windowMs: 10000 } }, pushBalance);

  // --- chat commands: arguments are client input, parsed strictly ---

  async function moveMoney(
    src: number,
    args: string[],
    account: Account,
    needsNearby: boolean,
  ): Promise<void> {
    const target = parseCount(args[0], MAX_SERVER_ID);
    const amount = parseCount(args[1], MAX_AMOUNT);
    if (target === null || amount === null || args.length !== 2) {
      return notify(src, account === 'cash' ? '/pay [id] [сумма]' : '/transfer [id] [сумма]');
    }
    if (!isOnline(target) || (needsNearby && !areNearby(src, target))) {
      return notify(src, needsNearby ? 'Игрок должен быть рядом' : 'Игрок не в сети');
    }

    const result = await economy.transfer(src, target, account, amount);
    if (!result.ok) return notify(src, ERROR_TEXT[result.error]);
    notify(src, `Вы передали $${amount} игроку ${GetPlayerName(String(target))}`);
    notify(target, `${GetPlayerName(String(src))} передал вам $${amount}`);
    await Promise.all([pushBalance(src), pushBalance(target)]);
  }

  registerPlayerCommand('pay', COMMAND_RATE, (src, args) => moveMoney(src, args, 'cash', true));
  registerPlayerCommand('transfer', COMMAND_RATE, (src, args) => moveMoney(src, args, 'bank', false));

  registerPlayerCommand('give', COMMAND_RATE, async (src, args) => {
    const target = parseCount(args[0], MAX_SERVER_ID);
    const item = args[1] ?? '';
    const count = parseCount(args[2], MAX_ITEM_COUNT);
    if (target === null || count === null || args.length !== 3)
      return notify(src, '/give [id] [предмет] [количество]');
    if (!isOnline(target) || !areNearby(src, target)) return notify(src, 'Игрок должен быть рядом');

    const result = await economy.giveItem(src, target, item, count);
    if (!result.ok) return notify(src, ERROR_TEXT[result.error]);
    const label = ITEMS[item as keyof typeof ITEMS].label;
    notify(src, `Вы передали: ${label} × ${count}`);
    notify(target, `${GetPlayerName(String(src))} передал вам: ${label} × ${count}`);
  });

  registerPlayerCommand('inventory', COMMAND_RATE, async (src) => {
    const result = await economy.items(src);
    if (!result.ok) return notify(src, ERROR_TEXT[result.error]);
    const list = result.value.map((stack) => `${ITEMS[stack.item].label} × ${stack.count}`).join(', ');
    notify(src, list || 'Инвентарь пуст');
  });

  // --- exports for other resources (jobs, shops) ---
  // The last argument is a callback: it works from Lua and C# resources too, where a JS Promise
  // returned across the runtime boundary can't be awaited reliably.

  type Callback = (result: Result<unknown>) => void;
  const respond = (promise: Promise<Result<unknown>>, cb: unknown) =>
    promise
      .then((result) => {
        if (typeof cb === 'function') (cb as Callback)(result);
      })
      .catch((err: unknown) => console.error('[economy] export failed', err));

  // An unknown account is refused, never defaulted: silently debiting "cash" would hide the caller's bug.
  const withAccount = (value: unknown, run: (account: Account) => Promise<Result<unknown>>) =>
    (ACCOUNTS as readonly unknown[]).includes(value)
      ? run(value as Account)
      : Promise.resolve<Result<unknown>>({ ok: false, error: 'invalid_account' });

  exports('getBalance', (src: number, cb: unknown) => respond(economy.balance(src), cb));
  exports('addMoney', (src: number, acc: unknown, amount: number, reason: string, cb: unknown) =>
    respond(withAccount(acc, (a) => economy.addMoney(src, a, amount, reason)).then(withBalancePush(src)), cb),
  );
  exports('removeMoney', (src: number, acc: unknown, amount: number, reason: string, cb: unknown) =>
    respond(
      withAccount(acc, (a) => economy.removeMoney(src, a, amount, reason)).then(withBalancePush(src)),
      cb,
    ),
  );
  exports('addItem', (src: number, item: string, count: number, cb: unknown) =>
    respond(economy.addItem(src, item, count), cb),
  );
  exports('removeItem', (src: number, item: string, count: number, cb: unknown) =>
    respond(economy.removeItem(src, item, count), cb),
  );
  exports('purchase', (src: number, acc: unknown, price: number, item: string, count: number, cb: unknown) =>
    respond(
      withAccount(acc, (a) => economy.purchase(src, a, price, item, count)).then(withBalancePush(src)),
      cb,
    ),
  );

  function withBalancePush(src: number) {
    return <T extends Result<unknown>>(result: T): T => {
      if (result.ok) void pushBalance(src);
      return result;
    };
  }
}
