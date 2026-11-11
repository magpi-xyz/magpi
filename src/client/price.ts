/**
 * Prices and bins.
 *
 * A pool's price lives on a grid of bins. Bin `id` holds the price
 * `(1 + step)^id` in raw token atoms, quote per base. These helpers convert
 * between that grid and human prices (decimals applied), exactly, with the
 * rounding direction always stated.
 *
 * Orientation: "base" and "quote" are the pool's canonical order (the base mint
 * sorts below the quote mint by address bytes), which is not always the order a
 * person quotes the pair in. Every helper returns quote per base; pass
 * `inverse: true` for base per quote.
 */
import {idFromUnitPrice, unitPrice, type ExactRatio} from '../../core/src/strategy.js';
import type {Pool} from './pool.js';

/** A price as a decimal string or number ("152.4", 0.000012) or an exact ratio. */
export type PriceInput = number | string | ExactRatio;

/** Parse a decimal (plain or exponent notation) into an exact ratio. */
export function decimalToRatio(value: number | string): ExactRatio {
  const text = typeof value === 'number' ? (Number.isFinite(value) ? value.toString() : '') : value.trim();
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) throw new Error(`Not a positive decimal price: ${String(value)}`);
  const [, whole, fraction = '', exponent = '0'] = match;
  let numerator = BigInt(whole + fraction), denominator = 10n ** BigInt(fraction.length);
  const shift = Number(exponent);
  if (shift > 0) numerator *= 10n ** BigInt(shift); else if (shift < 0) denominator *= 10n ** BigInt(-shift);
  if (numerator <= 0n) throw new Error(`Price must be above zero: ${String(value)}`);
  return {numerator, denominator};
}

const toRatio = (price: PriceInput): ExactRatio => (typeof price === 'object' ? price : decimalToRatio(price));
const units = (pool: Pick<Pool, 'base' | 'quote'>, inverse?: boolean) => ({baseDecimals: pool.base.decimals, quoteDecimals: pool.quote.decimals, reversed: inverse === true});

/** A ratio as a JavaScript number (full double precision, whatever its size). */
export function ratioToNumber(ratio: ExactRatio): number {
  if (ratio.numerator === 0n) return 0;
  // Shift so the integer quotient carries about 64 significant bits, then scale back.
  const bits = (n: bigint) => n.toString(2).length;
  const shift = Math.max(0, 64 - (bits(ratio.numerator) - bits(ratio.denominator)));
  return Number((ratio.numerator << BigInt(shift)) / ratio.denominator) / 2 ** shift;
}

/** Exact human price of a bin: quote per base, or base per quote with `inverse`. */
export function binPriceRatio(pool: Pick<Pool, 'base' | 'quote' | 'state'>, binId: number, options: {inverse?: boolean} = {}): ExactRatio {
  return unitPrice(binId, pool.state.step, units(pool, options.inverse));
}

/** Human price of a bin as a number: quote per base, or base per quote with `inverse`. */
export function binPrice(pool: Pick<Pool, 'base' | 'quote' | 'state'>, binId: number, options: {inverse?: boolean} = {}): number {
  return ratioToNumber(binPriceRatio(pool, binId, options));
}

/**
 * The bin for a human price. `rounding` is in terms of the price as given:
 * 'floor' is the bin whose price is at or below it, 'ceil' at or above, in the
 * orientation you passed (so with `inverse` a floor is a higher bin id).
 * 'nearest' picks whichever of the two is closer in ratio.
 */
export function binFromPrice(pool: Pick<Pool, 'base' | 'quote' | 'state'>, price: PriceInput, rounding: 'floor' | 'ceil' | 'nearest' = 'nearest', options: {inverse?: boolean} = {}): number {
  const ratio = toRatio(price), u = units(pool, options.inverse), step = pool.state.step;
  if (rounding !== 'nearest') {
    // A price passed as a number carries float error: one that is a bin's own price to
    // within a billionth names that bin, so `binPrice` output round-trips.
    // (also when it comes back as a decimal string).
    if (typeof price !== 'object') {
      const snapped = binFromPrice(pool, ratio, 'nearest', options), exact = binPrice(pool, snapped, options);
      if (Math.abs(Number(price) / exact - 1) < 1e-9) return snapped;
    }
    return idFromUnitPrice(ratio, step, u, rounding);
  }
  const low = idFromUnitPrice(ratio, step, u, 'floor'), high = idFromUnitPrice(ratio, step, u, 'ceil');
  if (low === high) return low;
  // Closer in ratio, measured in the pool's own orientation (quote per base):
  // price / P(low) against P(high) / price, i.e. price^2 against P(low) * P(high).
  const canonical = options.inverse ? {numerator: ratio.denominator, denominator: ratio.numerator} : ratio;
  const plain = units(pool), a = unitPrice(low, step, plain), b = unitPrice(high, step, plain);
  const left = canonical.numerator * canonical.numerator * a.denominator * b.denominator;
  const right = a.numerator * b.numerator * canonical.denominator * canonical.denominator;
  // `low`/`high` follow the displayed price; pick by the pool's own orientation.
  return left > right ? Math.max(low, high) : Math.min(low, high);
}

/** The pool's current price (its active bin). */
export function poolPrice(pool: Pick<Pool, 'base' | 'quote' | 'state'>, options: {inverse?: boolean} = {}): number {
  return binPrice(pool, pool.state.active, options);
}

/** Convert human units to token atoms exactly ("1.5" with 9 decimals is 1500000000). Rejects more decimals than the token has. */
export function toAtoms(amount: number | string, decimals: number): bigint {
  if (typeof amount === 'number' ? !(amount >= 0) : !/^\s*\d/.test(amount)) throw new Error(`Not a non-negative decimal amount: ${String(amount)}`);
  const {numerator, denominator} = decimalToRatioAllowZero(amount);
  const scaled = numerator * 10n ** BigInt(decimals);
  if (scaled % denominator !== 0n) throw new Error(`${String(amount)} has more than ${decimals} decimal places`);
  return scaled / denominator;
}

/** Token atoms as a decimal string in human units. */
export function fromAtoms(atoms: bigint, decimals: number): string {
  const negative = atoms < 0n, digits = (negative ? -atoms : atoms).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals), fraction = decimals ? digits.slice(-decimals).replace(/0+$/, '') : '';
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

function decimalToRatioAllowZero(value: number | string): ExactRatio {
  const text = typeof value === 'number' ? value.toString() : value.trim();
  if (/^0+(?:\.0+)?$/.test(text)) return {numerator: 0n, denominator: 1n};
  return decimalToRatio(value);
}
