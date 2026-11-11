/** The three shapes every Magpi integration knows by name. */
import {shapeTargetWeights} from '../../core/src/market.js';
import type {LiquidityShape} from './shape.js';

const native = (name: string, ordinal: 0 | 1 | 2, description: string): LiquidityShape =>
  ({name, description, weights: (bins, centre) => shapeTargetWeights(ordinal, [...bins], centre)});

/** The same value in every bin. */
export const spot: LiquidityShape = native('spot', 0, 'The same value in every bin of the range.');
/** Most value near the centre, tapering outward. */
export const curve: LiquidityShape = native('curve', 1, 'Most value near the centre bin, tapering toward the edges of the range.');
/** Most value at the edges, least near the centre. */
export const bidAsk: LiquidityShape = native('bidAsk', 2, 'Most value at the edges of the range, least near the centre bin.');
