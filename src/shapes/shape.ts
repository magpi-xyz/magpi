/**
 * Liquidity shapes: how a position spreads its value over its bins.
 *
 * A shape is a pure function from bins to relative weights. Every flow that
 * places liquidity (open, deposit, re-range, a new pool's first deposit)
 * accepts one. The SDK ships `spot`, `curve` and `bidAsk`; contributed
 * shapes live beside them in this folder (see CONTRIBUTING.md).
 */
import {MAX_WEIGHT, type TargetBin} from '../../core/src/market.js';

/**
 * A liquidity shape. Implement `weights`; the SDK validates the result.
 *
 * Weights are relative value per bin, whole numbers from 1 to 65,535: a bin of
 * weight 2 receives twice the value of a bin of weight 1. Which token a bin
 * holds follows from where it sits (above the active bin: base; below:
 * quote), not from the shape.
 */
export interface LiquidityShape {
  /** Short, stable identifier, for example `curve`. */
  readonly name: string;
  /** One paragraph in plain words: where the shape puts the most value. */
  readonly description: string;
  /**
   * The weight of every bin.
   * @param bins - The range's bins, ascending, without gaps or repeats.
   * @param centre - The bin the shape centres on: the pool's active bin, or the centre a flow was given.
   * @returns One entry per bin in `bins`.
   */
  weights(bins: readonly number[], centre: number): TargetBin[];
}

/** The largest weight a bin can have. */
export const MAX_SHAPE_WEIGHT = MAX_WEIGHT;

/** Run a shape and check its result: exactly the bins asked for, each with a whole weight from 1 to 65,535. */
export function shapeWeights(shape: LiquidityShape, bins: readonly number[], centre: number): TargetBin[] {
  const result = [...shape.weights(bins, centre)].sort((a, b) => a.id - b.id);
  if (result.length !== bins.length || result.some((t, i) => t.id !== bins[i])) throw new Error(`Shape ${shape.name} must return exactly one weight per bin of the range`);
  for (const t of result) if (!Number.isInteger(t.weight) || t.weight < 1 || t.weight > MAX_WEIGHT) throw new Error(`Shape ${shape.name} returned weight ${t.weight} for bin ${t.id}; weights are whole numbers from 1 to ${MAX_WEIGHT}`);
  return result;
}
