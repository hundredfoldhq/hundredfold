import { describe, expect, it } from 'vitest';
import { letterLabel } from './letter-label';

describe('letterLabel', () => {
  it.each([
    [0, 'a'],
    [1, 'b'],
    [25, 'z'],
    [26, 'aa'],
    [27, 'ab'],
    [51, 'az'],
    [52, 'ba'],
    [701, 'zz'],
    [702, 'aaa'],
    [703, 'aab'],
    [18278, 'aaaa'],
  ])('labels index %i as "%s"', (index, label) => {
    expect(letterLabel(index)).toBe(label);
  });

  it.each([-1, -26, -27])('gives an empty string for %i', (index) => {
    expect(letterLabel(index)).toBe('');
  });
});
