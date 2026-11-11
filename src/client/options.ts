/**
 * Strict options.
 *
 * Every flow refuses an option it does not know. A misspelled safety option
 * (`slipageBps`, `minAmountOut`) would otherwise be ignored and the default
 * used in its place; TypeScript catches that at compile time, JavaScript
 * callers and agents only at run time, here.
 *
 * Each list of names is checked against its type when the SDK compiles: a
 * new option that is not added to its list is a build error, so the lists
 * cannot drift from the types.
 */

/** Every key of `T`, listed: the compiler rejects a list that misses or invents one. */
export const keysOf = <T>() => <const K extends readonly (keyof T)[]>(
  keys: K & ([Exclude<keyof T, K[number]>] extends [never] ? unknown : {missing: Exclude<keyof T, K[number]>}),
): readonly string[] => keys as readonly string[];

function distance(a: string, b: string): number {
  const row = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1].toLowerCase() === b[j - 1].toLowerCase() ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

/**
 * Refuse anything but a plain object whose keys are all in `allowed`.
 * @param where - What is being checked, in words (for example "plan.swap").
 */
export function checkOptions(value: unknown, allowed: readonly string[], where: string): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${where} takes an object of options`);
  for (const key of Object.keys(value)) {
    if (allowed.includes(key)) continue;
    // A near spelling, or the name with a part left off (`minAmountOut` for `minAmountOutAtoms`).
    const lower = key.toLowerCase();
    const near = allowed.map(name => ({name, d: name.toLowerCase().startsWith(lower) && lower.length >= 4 ? 0 : distance(key, name)})).sort((a, b) => a.d - b.d)[0];
    const hint = near && near.d <= Math.max(2, Math.floor(key.length / 4)) ? ` Did you mean "${near.name}"?` : '';
    throw new TypeError(`${where}: unknown option "${key}".${hint} Known options: ${allowed.join(', ')}.`);
  }
}
