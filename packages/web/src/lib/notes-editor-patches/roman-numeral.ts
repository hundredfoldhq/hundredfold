const NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
  [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
  [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
];

/**
 * Upper-case Roman numeral for a positive whole number; 4000 and up carry on
 * with M. Zero or below gives an empty string.
 */
export function toRoman(value: number): string {
  let rest = value;
  let numeral = '';
  for (const [size, symbol] of NUMERALS) {
    for (; rest >= size; rest -= size) numeral += symbol;
  }
  return numeral;
}
