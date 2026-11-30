// Type guards for arguments of net events. Everything a client sends is `unknown` until checked here.

export type Check<T> = (value: unknown) => value is T;

export function str(minLength: number, maxLength: number): Check<string> {
  return (value): value is string =>
    typeof value === 'string' && value.length >= minLength && value.length <= maxLength;
}

export type Checks<T extends unknown[]> = { [K in keyof T]: Check<T[K]> };

// Exact length: extra arguments are as suspicious as missing ones.
export function checkArgs<T extends unknown[]>(args: unknown[], checks: Checks<T>): args is T {
  return args.length === checks.length && checks.every((check, i) => check(args[i]));
}

// Chat command arguments are strings; only plain digits count as a number ("1e6", "0x10", " 5" don't).
export function parseCount(raw: string | undefined, max: number): number | null {
  if (raw === undefined || !/^\d{1,9}$/.test(raw)) return null;
  const value = Number(raw);
  return value >= 1 && value <= max ? value : null;
}
