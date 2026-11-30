// Shared by server (rules) and client (labels). Item behaviour lives in code, so the catalog does too.

export const ITEMS = {
  water: { label: 'Вода' },
  sandwich: { label: 'Сэндвич' },
  bandage: { label: 'Бинт' },
  phone: { label: 'Телефон' },
  lockpick: { label: 'Отмычка' },
} as const;

export type ItemName = keyof typeof ITEMS;

export function isItemName(value: string): value is ItemName {
  return Object.prototype.hasOwnProperty.call(ITEMS, value);
}

export const ACCOUNTS = ['cash', 'bank'] as const;
export type Account = (typeof ACCOUNTS)[number];

/** Upper bound of one money operation: a bug that computes an absurd amount fails instead of minting money. */
export const MAX_AMOUNT = 1_000_000;
/** Same as the CHECK constraint on economy_items.count. */
export const MAX_ITEM_COUNT = 1000;
export const STARTING_CASH = 500;
export const STARTING_BANK = 5000;
/** Metres between players for hand-to-hand actions (/pay, /give). */
export const NEARBY_DISTANCE = 3;

export const EVENTS = {
  /** Client -> server: ask for the current balance (on resource start). */
  requestBalance: 'economy:requestBalance',
  /** Server -> owner client only: never broadcast someone's money. */
  balance: 'economy:balance',
} as const;
