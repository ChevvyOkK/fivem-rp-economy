import { isItemName, MAX_AMOUNT, MAX_ITEM_COUNT, type Account, type ItemName } from '../../shared/catalog';
import type {
  Balance,
  ItemOutcome,
  ItemStack,
  PlayerRecord,
  PurchaseOutcome,
  TransferOutcome,
} from './economy.repository';

// What the service needs from storage; EconomyRepository implements it, tests pass an in-memory one.
export interface EconomyStore {
  ensurePlayer(license: string, name: string): Promise<PlayerRecord>;
  balance(playerId: number): Promise<Balance>;
  items(playerId: number): Promise<ItemStack[]>;
  transfer(fromId: number, toId: number, account: Account, amount: number): Promise<TransferOutcome>;
  changeMoney(playerId: number, account: Account, delta: number, reason: string): Promise<Balance | null>;
  giveItem(fromId: number, toId: number, item: ItemName, count: number): Promise<ItemOutcome>;
  addItem(playerId: number, item: ItemName, count: number): Promise<ItemOutcome>;
  removeItem(playerId: number, item: ItemName, count: number): Promise<ItemOutcome>;
  purchase(
    playerId: number,
    account: Account,
    price: number,
    item: ItemName,
    count: number,
  ): Promise<PurchaseOutcome>;
}

export type EconomyError =
  | 'not_loaded'
  | 'invalid_amount'
  | 'invalid_item'
  | 'invalid_count'
  | 'invalid_reason'
  | 'invalid_account'
  | 'self'
  | 'insufficient_funds'
  | 'not_enough_items'
  | 'item_limit';

export type Result<T = undefined> = { ok: true; value: T } | { ok: false; error: EconomyError };

const fail = (error: EconomyError): { ok: false; error: EconomyError } => ({ ok: false, error });
const done = <T>(value: T): Result<T> => ({ ok: true, value });

// Reasons end up in the ledger; other resources pass them through exports.
const REASON = /^[a-z][a-z_]{1,31}$/;

export function isValidAmount(amount: unknown): amount is number {
  return typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0 && amount <= MAX_AMOUNT;
}

function isValidCount(count: unknown): count is number {
  return typeof count === 'number' && Number.isInteger(count) && count > 0 && count <= MAX_ITEM_COUNT;
}

export class EconomyService {
  // FXServer source id -> economy_players.id. Filled on join, emptied on drop.
  private readonly players = new Map<number, number>();

  constructor(private readonly store: EconomyStore) {}

  async join(src: number, license: string, name: string): Promise<Balance> {
    const player = await this.store.ensurePlayer(license, name);
    this.players.set(src, player.id);
    return { cash: player.cash, bank: player.bank };
  }

  leave(src: number): void {
    this.players.delete(src);
  }

  isLoaded(src: number): boolean {
    return this.players.has(src);
  }

  async balance(src: number): Promise<Result<Balance>> {
    const id = this.players.get(src);
    return id === undefined ? fail('not_loaded') : done(await this.store.balance(id));
  }

  async items(src: number): Promise<Result<ItemStack[]>> {
    const id = this.players.get(src);
    return id === undefined ? fail('not_loaded') : done(await this.store.items(id));
  }

  /** Player to player: /pay (cash, hand to hand) and /transfer (bank). */
  async transfer(fromSrc: number, toSrc: number, account: Account, amount: number): Promise<Result> {
    if (fromSrc === toSrc) return fail('self');
    if (!isValidAmount(amount)) return fail('invalid_amount');
    const fromId = this.players.get(fromSrc);
    const toId = this.players.get(toSrc);
    if (fromId === undefined || toId === undefined) return fail('not_loaded');

    const outcome = await this.store.transfer(fromId, toId, account, amount);
    return outcome === 'ok' ? done(undefined) : fail(outcome);
  }

  async giveItem(fromSrc: number, toSrc: number, item: string, count: number): Promise<Result> {
    if (fromSrc === toSrc) return fail('self');
    if (!isItemName(item)) return fail('invalid_item');
    if (!isValidCount(count)) return fail('invalid_count');
    const fromId = this.players.get(fromSrc);
    const toId = this.players.get(toSrc);
    if (fromId === undefined || toId === undefined) return fail('not_loaded');

    const outcome = await this.store.giveItem(fromId, toId, item, count);
    return outcome === 'ok' ? done(undefined) : fail(outcome);
  }

  // The methods below back the exports other resources call (jobs, shops). They are server code, but
  // their arguments are still checked: a bug in another resource must not mint money either.

  // The amount is checked before it gets a sign: removeMoney(-100) must not turn into a credit.
  async addMoney(src: number, account: Account, amount: number, reason: string): Promise<Result<Balance>> {
    if (!isValidAmount(amount)) return fail('invalid_amount');
    return this.changeMoney(src, account, amount, reason);
  }

  async removeMoney(src: number, account: Account, amount: number, reason: string): Promise<Result<Balance>> {
    if (!isValidAmount(amount)) return fail('invalid_amount');
    return this.changeMoney(src, account, -amount, reason);
  }

  async addItem(src: number, item: string, count: number): Promise<Result> {
    return this.changeItem(src, item, count, (id, name) => this.store.addItem(id, name, count));
  }

  async removeItem(src: number, item: string, count: number): Promise<Result> {
    return this.changeItem(src, item, count, (id, name) => this.store.removeItem(id, name, count));
  }

  async purchase(src: number, account: Account, price: number, item: string, count: number): Promise<Result> {
    if (!isValidAmount(price)) return fail('invalid_amount');
    if (!isItemName(item)) return fail('invalid_item');
    if (!isValidCount(count)) return fail('invalid_count');
    const id = this.players.get(src);
    if (id === undefined) return fail('not_loaded');

    const outcome = await this.store.purchase(id, account, price, item, count);
    return outcome === 'ok' ? done(undefined) : fail(outcome);
  }

  private async changeMoney(
    src: number,
    account: Account,
    delta: number,
    reason: string,
  ): Promise<Result<Balance>> {
    if (!REASON.test(reason)) return fail('invalid_reason');
    const id = this.players.get(src);
    if (id === undefined) return fail('not_loaded');

    const balance = await this.store.changeMoney(id, account, delta, reason);
    return balance ? done(balance) : fail('insufficient_funds');
  }

  private async changeItem(
    src: number,
    item: string,
    count: number,
    apply: (playerId: number, item: ItemName) => Promise<ItemOutcome>,
  ): Promise<Result> {
    if (!isItemName(item)) return fail('invalid_item');
    if (!isValidCount(count)) return fail('invalid_count');
    const id = this.players.get(src);
    if (id === undefined) return fail('not_loaded');

    const outcome = await apply(id, item);
    return outcome === 'ok' ? done(undefined) : fail(outcome);
  }
}
