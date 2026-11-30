import { describe, expect, it } from 'vitest';
import { nextDatedSku, normalizeSku } from './domain';

describe('nextDatedSku', () => {
  it('nextDatedSku returns YYYYMMDD-001 when no SKU is taken for that day', () => {
    expect(nextDatedSku('20261130', [])).toBe('20261130-001');
  });

  it('nextDatedSku returns one past the highest taken suffix and ignores other days and malformed SKUs', () => {
    expect(nextDatedSku('20261130', ['20261130-001', '20261130-009', '20261129-999', '20261130-xx', 'bad'])).toBe('20261130-010');
  });

  it('nextDatedSku goes to four digits past 999 and always returns a SKU normalizeSku accepts', () => {
    const result = nextDatedSku('20261130', ['20261130-999']);
    expect(result).toBe('20261130-1000');
    expect(normalizeSku(result)).toBe(result);
  });
});
