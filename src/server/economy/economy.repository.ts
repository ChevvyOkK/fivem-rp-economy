import {
  MAX_ITEM_COUNT,
  STARTING_BANK,
  STARTING_CASH,
  type Account,
  type ItemName,
} from '../../shared/catalog';
import type { Sql, SqlRunner, WriteResult } from '../core/sql';

export interface Balance {
  cash: number;
  bank: number;
}

export interface PlayerRecord extends Balance {
  id: number;
}

export interface ItemStack {
  item: ItemName;
  count: number;
}

export type TransferOutcome = 'ok' | 'insufficient_funds';
export type ItemOutcome = 'ok' | 'not_enough_items' | 'item_limit';
export type PurchaseOutcome = 'ok' | 'insufficient_funds' | 'item_limit';

// Every operation that touches money or items:
// 1. locks the players involved, always in ascending id order (no deadlock on A->B vs B->A);
// 2. debits with a conditional UPDATE (`... AND cash >= ?`): check and write in one statement;
// 3. writes the ledger row in the same transaction.
export class EconomyRepository {
  constructor(private readonly sql: Sql) {}

  /** Creates the player on first join with starting money (and its ledger rows); updates the name later. */
  ensurePlayer(license: string, name: string): Promise<PlayerRecord> {
    let player: PlayerRecord | undefined;
    return this.sql
      .transaction(async (tx) => {
        const [existing] = await tx.query<PlayerRecord[]>(
          'SELECT id, cash, bank FROM economy_players WHERE license = ? FOR UPDATE',
          [license],
        );
        if (existing) {
          await tx.query('UPDATE economy_players SET name = ? WHERE id = ?', [name, existing.id]);
          player = existing;
          return true;
        }

        // The UNIQUE key on license still guards a simultaneous first join: the second INSERT fails.
        const created = await tx.query<WriteResult>(
          'INSERT INTO economy_players (license, name, cash, bank) VALUES (?, ?, ?, ?)',
          [license, name, STARTING_CASH, STARTING_BANK],
        );
        // Starting money enters the economy here, so it is recorded like any other income.
        await ledger(tx, created.insertId, 'cash', STARTING_CASH, STARTING_CASH, 'starting');
        await ledger(tx, created.insertId, 'bank', STARTING_BANK, STARTING_BANK, 'starting');
        player = { id: created.insertId, cash: STARTING_CASH, bank: STARTING_BANK };
        return true;
      })
      .then(() => player!);
  }

  async balance(playerId: number): Promise<Balance> {
    const [row] = await this.sql.query<Balance[]>('SELECT cash, bank FROM economy_players WHERE id = ?', [
      playerId,
    ]);
    if (!row) throw new Error(`Player ${playerId} not found`);
    return row;
  }

  async items(playerId: number): Promise<ItemStack[]> {
    return this.sql.query<ItemStack[]>(
      'SELECT item, count FROM economy_items WHERE player_id = ? ORDER BY item',
      [playerId],
    );
  }

  transfer(fromId: number, toId: number, account: Account, amount: number): Promise<TransferOutcome> {
    let outcome: TransferOutcome = 'ok';
    return this.sql
      .transaction(async (tx) => {
        await lockPlayers(tx, [fromId, toId]);
        if (!(await changeMoney(tx, fromId, account, -amount, 'transfer_out', toId))) {
          outcome = 'insufficient_funds';
          return false;
        }
        await changeMoney(tx, toId, account, amount, 'transfer_in', fromId);
        return true;
      })
      .then(() => outcome);
  }

  /** For other resources (exports): a signed change of one balance. Null when a debit isn't covered. */
  changeMoney(playerId: number, account: Account, delta: number, reason: string): Promise<Balance | null> {
    let balance: Balance | null = null;
    return this.sql
      .transaction(async (tx) => {
        await lockPlayers(tx, [playerId]);
        if (!(await changeMoney(tx, playerId, account, delta, reason, null))) return false;
        balance = await readBalance(tx, playerId);
        return true;
      })
      .then(() => balance);
  }

  giveItem(fromId: number, toId: number, item: ItemName, count: number): Promise<ItemOutcome> {
    let outcome: ItemOutcome = 'ok';
    return this.sql
      .transaction(async (tx) => {
        await lockPlayers(tx, [fromId, toId]);
        if (!(await takeItem(tx, fromId, item, count))) {
          outcome = 'not_enough_items';
          return false;
        }
        if (!(await putItem(tx, toId, item, count))) {
          outcome = 'item_limit';
          return false;
        }
        return true;
      })
      .then(() => outcome);
  }

  addItem(playerId: number, item: ItemName, count: number): Promise<ItemOutcome> {
    return this.sql
      .transaction(async (tx) => {
        await lockPlayers(tx, [playerId]);
        return putItem(tx, playerId, item, count);
      })
      .then((ok) => (ok ? 'ok' : 'item_limit'));
  }

  removeItem(playerId: number, item: ItemName, count: number): Promise<ItemOutcome> {
    return this.sql
      .transaction(async (tx) => {
        await lockPlayers(tx, [playerId]);
        return takeItem(tx, playerId, item, count);
      })
      .then((ok) => (ok ? 'ok' : 'not_enough_items'));
  }

  // Money and item in one transaction. Two separate calls (removeMoney, then addItem) would leave
  // a window where a crash or a full inventory loses the money or mints the item.
  purchase(
    playerId: number,
    account: Account,
    price: number,
    item: ItemName,
    count: number,
  ): Promise<PurchaseOutcome> {
    let outcome: PurchaseOutcome = 'ok';
    return this.sql
      .transaction(async (tx) => {
        await lockPlayers(tx, [playerId]);
        if (!(await changeMoney(tx, playerId, account, -price, 'purchase', null))) {
          outcome = 'insufficient_funds';
          return false;
        }
        if (!(await putItem(tx, playerId, item, count))) {
          outcome = 'item_limit';
          return false;
        }
        return true;
      })
      .then(() => outcome);
  }
}

// The player rows are the lock for everything a player owns: money and items.
async function lockPlayers(tx: SqlRunner, ids: number[]): Promise<void> {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  await tx.query(
    `SELECT id FROM economy_players WHERE id IN (${sorted.map(() => '?').join(', ')}) ORDER BY id FOR UPDATE`,
    sorted,
  );
}

// The account name is one of two literals checked by the type, never player input: safe to inline.
async function changeMoney(
  tx: SqlRunner,
  playerId: number,
  account: Account,
  delta: number,
  reason: string,
  counterpartyId: number | null,
): Promise<boolean> {
  const column = account === 'cash' ? 'cash' : 'bank';
  const result = await tx.query<WriteResult>(
    // `cash >= ?` with a positive number, not `cash + ? >= 0`: the column is UNSIGNED, and MariaDB
    // evaluates `cash + -500` as unsigned, raising "out of range" instead of matching no row.
    `UPDATE economy_players SET ${column} = ${column} + ? WHERE id = ? AND ${column} >= ?`,
    [delta, playerId, Math.max(-delta, 0)],
  );
  if (result.affectedRows !== 1) return false;
  const balance = await readBalance(tx, playerId);
  await ledger(tx, playerId, account, delta, balance[account], reason, counterpartyId);
  return true;
}

async function readBalance(tx: SqlRunner, playerId: number): Promise<Balance> {
  const [row] = await tx.query<Balance[]>('SELECT cash, bank FROM economy_players WHERE id = ?', [playerId]);
  if (!row) throw new Error(`Player ${playerId} not found`);
  return row;
}

async function ledger(
  tx: SqlRunner,
  playerId: number,
  account: Account,
  amount: number,
  balanceAfter: number,
  reason: string,
  counterpartyId: number | null = null,
): Promise<void> {
  await tx.query(
    'INSERT INTO economy_ledger (player_id, account, amount, balance_after, reason, counterparty_id) VALUES (?, ?, ?, ?, ?, ?)',
    [playerId, account, amount, balanceAfter, reason, counterpartyId],
  );
}

// A partial take updates the stack; taking the whole stack deletes the row (count > 0 is a CHECK).
async function takeItem(tx: SqlRunner, playerId: number, item: ItemName, count: number): Promise<boolean> {
  const partial = await tx.query<WriteResult>(
    'UPDATE economy_items SET count = count - ? WHERE player_id = ? AND item = ? AND count > ?',
    [count, playerId, item, count],
  );
  if (partial.affectedRows === 1) return true;
  const whole = await tx.query<WriteResult>(
    'DELETE FROM economy_items WHERE player_id = ? AND item = ? AND count = ?',
    [playerId, item, count],
  );
  return whole.affectedRows === 1;
}

// The players are locked, so the count read here can't change before the write.
async function putItem(tx: SqlRunner, playerId: number, item: ItemName, count: number): Promise<boolean> {
  const [row] = await tx.query<Array<{ count: number }>>(
    'SELECT count FROM economy_items WHERE player_id = ? AND item = ?',
    [playerId, item],
  );
  if ((row?.count ?? 0) + count > MAX_ITEM_COUNT) return false;
  await tx.query(
    'INSERT INTO economy_items (player_id, item, count) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE count = count + VALUES(count)',
    [playerId, item, count],
  );
  return true;
}
