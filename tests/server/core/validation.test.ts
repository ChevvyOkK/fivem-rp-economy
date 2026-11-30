import { describe, expect, it } from 'vitest';
import { checkArgs, parseCount, str, type Checks } from '../../../src/server/core/validation';

describe('parseCount', () => {
  it('accepts plain digits within range', () => {
    expect(parseCount('250', 1000)).toBe(250);
  });

  it.each(['0', '1001', '-5', '1e3', '0x10', ' 5', '5.5', '', undefined])('rejects %j', (raw) => {
    expect(parseCount(raw, 1000)).toBeNull();
  });
});

describe('checkArgs', () => {
  const checks: Checks<[string]> = [str(1, 10)];

  it('needs the exact number of valid arguments', () => {
    expect(checkArgs(['ok'], checks)).toBe(true);
    expect(checkArgs([], checks)).toBe(false);
    expect(checkArgs(['ok', 'extra'], checks)).toBe(false);
    expect(checkArgs([42], checks)).toBe(false);
  });
});
