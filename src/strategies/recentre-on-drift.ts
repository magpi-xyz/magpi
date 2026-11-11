/**
 * Example strategy: keep a position centred on the pool's price.
 *
 * When the active bin has drifted more than `maxDriftBins` from the middle of
 * the position's range, re-lay the same number of bins around the active bin
 * with one token-free move. It is a pattern to copy, not a recommendation:
 * the right drift threshold depends on the pair, the bin step and fees, and is
 * the caller's to choose.
 */
import type {ShapeInput} from '../client/intent.js';
import {binFromPrice, type PriceInput} from '../client/price.js';
import type {Strategy} from './strategy.js';
import {checkOptions, keysOf} from '../client/options.js';

const CONFIG = keysOf<RecentreOnDriftConfig>()(['maxDriftBins', 'width', 'reference', 'shape', 'compoundFees']);

/** Settings for `recentreOnDrift`. */
export type RecentreOnDriftConfig = {
  /** Act when the active bin is more than this many bins from the range's middle. */
  maxDriftBins: number;
  /** Bins to keep each side of the active bin. Default: as many bins as the position holds now (a one-sided position holds fewer after each move, so set this for one). */
  width?: {below: number; above: number};
  /**
   * The market price as you see it elsewhere (quote per base, or base per quote with `inverse`),
   * and how many bins the pool's active bin may differ from it. When a position is out of range,
   * the active bin sits in empty bins and anyone can move it without a trade; without this check
   * the strategy would re-lay the position around whatever price it finds. Strongly recommended.
   */
  reference?: {price: PriceInput; inverse?: boolean; maxDeviationBins: number};
  /** Shape of the re-laid range. Default `spot`. */
  shape?: ShapeInput;
  /** Reinvest earned fees in the same move. Default false. */
  compoundFees?: boolean;
};

/** Reference strategy: re-centre a position when the price drifts more than a set number of bins from its centre. An example, not a recommendation. */
export const recentreOnDrift: Strategy<RecentreOnDriftConfig> = {
  name: 'recentre-on-drift',
  describe: config => `Re-centres the position on the pool's active bin with one token-free move when the active bin is more than ${config.maxDriftBins} bins from the middle of the position's range.`,
  async decide({magpi, target, pool, summary}, config) {
    checkOptions(config, CONFIG, 'recentreOnDrift config');
    if (config.width !== undefined) checkOptions(config.width, ['below', 'above'], 'recentreOnDrift width');
    if (config.reference !== undefined) checkOptions(config.reference, ['price', 'inverse', 'maxDeviationBins'], 'recentreOnDrift reference');
    if (!Number.isInteger(config.maxDriftBins) || config.maxDriftBins < 0) throw new Error('maxDriftBins must be a whole number of bins');
    if (!summary?.range) return {action: 'hold', reason: 'The position holds no liquidity.'};
    const {lowerBin, upperBin, activeBin} = summary.range;
    const middle = Math.floor((lowerBin + upperBin) / 2), drift = Math.abs(activeBin - middle);
    if (config.reference) {
      const expected = binFromPrice(pool, config.reference.price, 'nearest', {inverse: config.reference.inverse}), off = Math.abs(activeBin - expected);
      if (off > config.reference.maxDeviationBins) return {action: 'hold', reason: `The pool's active bin ${activeBin} is ${off} bins from the reference price (bin ${expected}), over the limit of ${config.reference.maxDeviationBins}: the pool price is not trusted.`};
    }
    if (drift <= config.maxDriftBins) return {action: 'hold', reason: `The active bin ${activeBin} is ${drift} bins from the range's middle (${middle}); the limit is ${config.maxDriftBins}.`};
    const plan = await magpi.plan.recentre({...target, ...(config.width ? {range: config.width} : {}), shape: config.shape, compoundFees: config.compoundFees});
    return {action: 'act', reason: `The active bin ${activeBin} is ${drift} bins from the range's middle (${middle}), over the limit of ${config.maxDriftBins}.`, plan};
  },
};
