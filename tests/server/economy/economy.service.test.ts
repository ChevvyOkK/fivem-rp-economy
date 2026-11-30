import { beforeEach, describe, expect, it } from 'vitest';
import type { Account, ItemName } from '../../../src/shared/catalog';
import type {
  Balance,
  ItemOutcome,
  PurchaseOutcome,
  TransferOutcome,
} from '../../../src/server/economy/economy.repository';
import { EconomyService, type EconomyStore } from '../../../src/server/economy/economy.service';

// Records what reached storage. Rules are tested here; the SQL and its races run on MariaDB.
class FakeStore implements EconomyStore {
  readonly calls: string[] = [];
  transferOutcome: TransferOutcome = 'ok';

  async ensurePlayer(license: string) {
    return { id: license === 'license:a' ? 1 : 2, cash: 500, bank: 5000 };
  }
  async balance(): Promise<Balance> {
    return { cash: 500, bank: 5000 };
  }
  async items() {
    return [];
  }
  async transfer(fromId: number, toId: number, account: Account, amount: number) {
    this.calls.push(`transfer ${fromId}->${toId} ${account} ${amount}`);
    return this.transferOutcome;
  }
  async changeMoney(playerId: number, account: Account, delta: number, reason: string) {
    this.calls.push(`change ${playerId} ${account} ${delta} ${reason}`);
    return delta < -500 ? null : { cash: 500 + delta, bank: 5000 };
  }
  async giveItem(fromId: number, toId: number, item: ItemName, count: number): Promise<ItemOutcome> {
    this.calls.push(`give ${fromId}->${toId} ${item} ${count}`);
    return 'ok';
  }
  async addItem(): Promise<ItemOutcome> {
    return 'ok';
  }
  async removeItem(): Promise<ItemOutcome> {
    return 'not_enough_items';
  }
  async purchase(
    playerId: number,
    account: Account,
    price: number,
    item: ItemName,
    count: number,
  ): Promise<PurchaseOutcome> {
    this.calls.push(`purchase ${playerId} ${account} ${price} ${item} ${count}`);
    return 'ok';
  }
}

const A = 11;
const B = 22;

describe('EconomyService', () => {
  let store: FakeStore;
  let economy: EconomyService;

  beforeEach(async () => {
    store = new FakeStore();
    economy = new EconomyService(store);
    await economy.join(A, 'license:a', 'Alice');
    await economy.join(B, 'license:b', 'Bob');
  });

  describe('transfer', () => {
    it('maps server ids to stored players', async () => {
      expect(await economy.transfer(A, B, 'cash', 100)).toEqual({ ok: true, value: undefined });
      expect(store.calls).toEqual(['transfer 1->2 cash 100']);
    });

    it.each([0, -100, 1.5, Number.NaN, 2_000_000])(
      'refuses amount %s before touching storage',
      async (amount) => {
        expect(await economy.transfer(A, B, 'cash', amount)).toEqual({ ok: false, error: 'invalid_amount' });
        expect(store.calls).toEqual([]);
      },
    );

    it('refuses paying yourself and players that are not loaded', async () => {
      expect(await economy.transfer(A, A, 'cash', 10)).toEqual({ ok: false, error: 'self' });
      expect(await economy.transfer(A, 99, 'cash', 10)).toEqual({ ok: false, error: 'not_loaded' });
      economy.leave(B);
      expect(await economy.transfer(A, B, 'cash', 10)).toEqual({ ok: false, error: 'not_loaded' });
    });

    it('passes the storage refusal through', async () => {
      store.transferOutcome = 'insufficient_funds';
      expect(await economy.transfer(A, B, 'bank', 10)).toEqual({ ok: false, error: 'insufficient_funds' });
    });
  });

  describe('items', () => {
    it('refuses unknown items, including prototype keys', async () => {
      expect(await economy.giveItem(A, B, 'rocket_launcher', 1)).toEqual({
        ok: false,
        error: 'invalid_item',
      });
      expect(await economy.giveItem(A, B, 'toString', 1)).toEqual({ ok: false, error: 'invalid_item' });
    });

    it('refuses counts outside 1..1000', async () => {
      expect(await economy.giveItem(A, B, 'water', 0)).toEqual({ ok: false, error: 'invalid_count' });
      expect(await economy.giveItem(A, B, 'water', 1001)).toEqual({ ok: false, error: 'invalid_count' });
    });
  });

  describe('exports for other resources', () => {
    it('records the reason of every money change', async () => {
      await economy.addMoney(A, 'cash', 250, 'job_delivery');
      await economy.removeMoney(A, 'bank', 40, 'fine');
      expect(store.calls).toEqual(['change 1 cash 250 job_delivery', 'change 1 bank -40 fine']);
    });

    it('refuses a negative amount instead of flipping its sign', async () => {
      expect(await economy.removeMoney(A, 'cash', -100, 'fine')).toEqual({
        ok: false,
        error: 'invalid_amount',
      });
      expect(await economy.addMoney(A, 'cash', -100, 'job_delivery')).toEqual({
        ok: false,
        error: 'invalid_amount',
      });
      expect(store.calls).toEqual([]);
    });

    it.each(['', 'Fine', 'drop table', 'x', 'a'.repeat(33)])('refuses reason %j', async (reason) => {
      expect(await economy.addMoney(A, 'cash', 10, reason)).toEqual({ ok: false, error: 'invalid_reason' });
    });

    it('reports an uncovered debit as insufficient funds', async () => {
      expect(await economy.removeMoney(A, 'cash', 600, 'fine')).toEqual({
        ok: false,
        error: 'insufficient_funds',
      });
    });

    it('checks the price and the item of a purchase before storage', async () => {
      expect(await economy.purchase(A, 'cash', 0, 'water', 1)).toEqual({
        ok: false,
        error: 'invalid_amount',
      });
      expect(await economy.purchase(A, 'cash', 50, 'gold', 1)).toEqual({ ok: false, error: 'invalid_item' });
      expect(await economy.purchase(A, 'cash', 50, 'water', 2)).toEqual({ ok: true, value: undefined });
      expect(store.calls).toEqual(['purchase 1 cash 50 water 2']);
    });
  });
});
