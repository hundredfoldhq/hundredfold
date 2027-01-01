/** Lowercase letter label of a zero-based list index: a-z, then aa, ab and so on. Negative gives "". */
export function letterLabel(index: number): string {
  let label = '';
  for (let rest = index; rest >= 0; rest = Math.floor(rest / 26) - 1) {
    label = String.fromCharCode('a'.charCodeAt(0) + (rest % 26)) + label;
  }
  return label;
}
