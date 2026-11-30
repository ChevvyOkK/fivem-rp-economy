import 'dotenv/config';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { EconomyRepository } from '../../src/server/economy/economy.repository';
import { createTestSql, testDatabaseUrl } from './mysql-sql';

const { sql, pool } = createTestSql(testDatabaseUrl());
const repo = new EconomyRepository(sql);

beforeEach(async () => {
  // Children first: the ledger's RESTRICT foreign key forbids deleting players with history.
  await pool.query('DELETE FROM economy_ledger');
  await pool.query('DELETE FROM economy_items');
  await pool.query('DELETE FROM economy_players');
});

afterAll(() => pool.end());

async function player(name: string, cash = 500, bank = 5000): Promise<number> {
  const { id } = await repo.ensurePlayer(`license:${name}`, name);
  await pool.query('UPDATE economy_players SET cash = ?, bank = ? WHERE id = ?', [cash, bank, id]);
  // The direct UPDATE above bypasses the ledger, so the starting rows are rewritten to match it.
  await pool.query('DELETE FROM economy_ledger WHERE player_id = ?', [id]);
  await pool.query(
    "INSERT INTO economy_ledger (player_id, account, amount, balance_after, reason) VALUES (?, 'cash', ?, ?, 'starting'), (?, 'bank', ?, ?, 'starting')",
    [id, cash, cash, id, bank, bank],
  );
  return id;
}

async function giveDirect(playerId: number, item: string, count: number): Promise<void> {
  await pool.query('INSERT INTO economy_items (player_id, item, count) VALUES (?, ?, ?)', [
    playerId,
    item,
    count,
  ]);
}

async function itemCount(playerId: number, item: string): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT count FROM economy_items WHERE player_id = ? AND item = ?',
    [playerId, item],
  );
  return rows[0]?.count ?? 0;
}

// The invariant behind "no dupes": for every player and account the ledger adds up to the balance.
async function expectLedgerMatchesBalances(): Promise<void> {
  const [rows] = await pool.query<RowDataPacket[]>(`
    SELECT p.id, p.cash, p.bank,
      COALESCE(SUM(CASE WHEN l.account = 'cash' THEN l.amount END), 0) AS ledger_cash,
      COALESCE(SUM(CASE WHEN l.account = 'bank' THEN l.amount END), 0) AS ledger_bank
    FROM economy_players p LEFT JOIN economy_ledger l ON l.player_id = p.id
    GROUP BY p.id, p.cash, p.bank`);
  for (const row of rows) {
    expect(Number(row.ledger_cash)).toBe(row.cash);
    expect(Number(row.ledger_bank)).toBe(row.bank);
  }
}

describe('ensurePlayer', () => {
  it('creates a player with starting money recorded in the ledger, then only updates the name', async () => {
    const created = await repo.ensurePlayer('license:abc', 'Old Name');
    expect(created).toMatchObject({ cash: 500, bank: 5000 });

    const again = await repo.ensurePlayer('license:abc', 'New Name');
    expect(again.id).toBe(created.id);
    const [rows] = await pool.query<RowDataPacket[]>('SELECT name FROM economy_players');
    expect(rows).toEqual([{ name: 'New Name' }]);
    await expectLedgerMatchesBalances();
  });

  it('creates one row when the same license joins twice at once; the loser fails on the UNIQUE key', async () => {
    const results = await Promise.allSettled([
      repo.ensurePlayer('license:twin', 'A'),
      repo.ensurePlayer('license:twin', 'B'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    const [rows] = await pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM economy_players');
    expect(rows[0]?.n).toBe(1);
  });
});

describe('transfer', () => {
  it('moves money and writes both ledger rows with the counterparty', async () => {
    const a = await player('a', 500);
    const b = await player('b', 0);

    expect(await repo.transfer(a, b, 'cash', 120)).toBe('ok');
    expect(await repo.balance(a)).toEqual({ cash: 380, bank: 5000 });
    expect(await repo.balance(b)).toEqual({ cash: 120, bank: 5000 });

    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT player_id, amount, balance_after, counterparty_id FROM economy_ledger WHERE reason LIKE 'transfer%' ORDER BY id",
    );
    expect(rows).toEqual([
      { player_id: a, amount: -120, balance_after: 380, counterparty_id: b },
      { player_id: b, amount: 120, balance_after: 120, counterparty_id: a },
    ]);
  });

  it('refuses an uncovered transfer and changes nothing', async () => {
    const a = await player('a', 100);
    const b = await player('b', 0);
    expect(await repo.transfer(a, b, 'cash', 101)).toBe('insufficient_funds');
    expect((await repo.balance(a)).cash).toBe(100);
    expect((await repo.balance(b)).cash).toBe(0);
    await expectLedgerMatchesBalances();
  });

  it('lets exactly as many of 20 simultaneous transfers through as the balance covers', async () => {
    const a = await player('a', 500);
    const b = await player('b', 0);

    const outcomes = await Promise.all(Array.from({ length: 20 }, () => repo.transfer(a, b, 'cash', 100)));

    expect(outcomes.filter((o) => o === 'ok')).toHaveLength(5);
    expect((await repo.balance(a)).cash).toBe(0);
    expect((await repo.balance(b)).cash).toBe(500);
    await expectLedgerMatchesBalances();
  });

  it('runs opposite transfers at the same time without a deadlock', async () => {
    const a = await player('a', 1000);
    const b = await player('b', 1000);

    const outcomes = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        i % 2 ? repo.transfer(a, b, 'bank', 10) : repo.transfer(b, a, 'bank', 10),
      ),
    );

    expect(outcomes.every((o) => o === 'ok')).toBe(true);
    const total = (await repo.balance(a)).bank + (await repo.balance(b)).bank;
    expect(total).toBe(10_000);
    await expectLedgerMatchesBalances();
  });
});

describe('changeMoney', () => {
  it('returns the new balance, or null for an uncovered debit with no ledger row', async () => {
    const a = await player('a', 50);
    expect(await repo.changeMoney(a, 'cash', 25, 'job_delivery')).toEqual({ cash: 75, bank: 5000 });
    expect(await repo.changeMoney(a, 'cash', -100, 'fine')).toBeNull();

    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM economy_ledger WHERE reason = 'fine'",
    );
    expect(rows[0]?.n).toBe(0);
    await expectLedgerMatchesBalances();
  });
});

describe('items', () => {
  it('moves part of a stack, then the whole rest deletes the row', async () => {
    const a = await player('a');
    const b = await player('b');
    await giveDirect(a, 'water', 5);

    expect(await repo.giveItem(a, b, 'water', 2)).toBe('ok');
    expect([await itemCount(a, 'water'), await itemCount(b, 'water')]).toEqual([3, 2]);
    expect(await repo.giveItem(a, b, 'water', 3)).toBe('ok');
    expect(await repo.items(a)).toEqual([]);
    expect(await repo.items(b)).toEqual([{ item: 'water', count: 5 }]);
  });

  it('refuses giving more than you have', async () => {
    const a = await player('a');
    const b = await player('b');
    await giveDirect(a, 'bandage', 1);
    expect(await repo.giveItem(a, b, 'bandage', 2)).toBe('not_enough_items');
    expect(await repo.giveItem(a, b, 'phone', 1)).toBe('not_enough_items');
    expect(await itemCount(a, 'bandage')).toBe(1);
  });

  it('rolls the take back when the receiver would go over the stack limit', async () => {
    const a = await player('a');
    const b = await player('b');
    await giveDirect(a, 'water', 5);
    await giveDirect(b, 'water', 999);

    expect(await repo.giveItem(a, b, 'water', 2)).toBe('item_limit');
    expect([await itemCount(a, 'water'), await itemCount(b, 'water')]).toEqual([5, 999]);
  });

  it('gives each item once when 10 gives of 1 race over a stack of 5', async () => {
    const a = await player('a');
    const b = await player('b');
    await giveDirect(a, 'lockpick', 5);

    const outcomes = await Promise.all(Array.from({ length: 10 }, () => repo.giveItem(a, b, 'lockpick', 1)));

    expect(outcomes.filter((o) => o === 'ok')).toHaveLength(5);
    expect([await itemCount(a, 'lockpick'), await itemCount(b, 'lockpick')]).toEqual([0, 5]);
  });

  it('adds and removes items for other resources', async () => {
    const a = await player('a');
    expect(await repo.addItem(a, 'sandwich', 3)).toBe('ok');
    expect(await repo.addItem(a, 'sandwich', 998)).toBe('item_limit');
    expect(await repo.removeItem(a, 'sandwich', 4)).toBe('not_enough_items');
    expect(await repo.removeItem(a, 'sandwich', 3)).toBe('ok');
    expect(await repo.items(a)).toEqual([]);
  });
});

describe('purchase', () => {
  it('takes the money and gives the item in one step', async () => {
    const a = await player('a', 500);
    expect(await repo.purchase(a, 'cash', 30, 'sandwich', 2)).toBe('ok');
    expect((await repo.balance(a)).cash).toBe(470);
    expect(await itemCount(a, 'sandwich')).toBe(2);
    await expectLedgerMatchesBalances();
  });

  it('keeps the money when the item does not fit', async () => {
    const a = await player('a', 500);
    await giveDirect(a, 'water', 1000);
    expect(await repo.purchase(a, 'cash', 10, 'water', 1)).toBe('item_limit');
    expect((await repo.balance(a)).cash).toBe(500);
    await expectLedgerMatchesBalances();
  });

  it('sells as many as the balance covers when 10 purchases race', async () => {
    const a = await player('a', 500);

    const outcomes = await Promise.all(
      Array.from({ length: 10 }, () => repo.purchase(a, 'cash', 100, 'phone', 1)),
    );

    expect(outcomes.filter((o) => o === 'ok')).toHaveLength(5);
    expect((await repo.balance(a)).cash).toBe(0);
    expect(await itemCount(a, 'phone')).toBe(5);
    await expectLedgerMatchesBalances();
  });
});

describe('the database constraints behind the code', () => {
  it('rejects a negative balance and an empty stack even from raw SQL', async () => {
    const a = await player('a', 10);
    await expect(
      pool.query('UPDATE economy_players SET cash = cash - 20 WHERE id = ?', [a]),
    ).rejects.toThrow();
    await expect(
      pool.query("INSERT INTO economy_items (player_id, item, count) VALUES (?, 'water', 0)", [a]),
    ).rejects.toThrow();
  });

  it('rolls back and rethrows when the work fails midway', async () => {
    const a = await player('a', 500);
    await expect(
      sql.transaction(async (tx) => {
        await tx.query('UPDATE economy_players SET cash = 0 WHERE id = ?', [a]);
        throw new Error('crash after the debit');
      }),
    ).rejects.toThrow('crash after the debit');
    expect((await repo.balance(a)).cash).toBe(500);
  });
});
