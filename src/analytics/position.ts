/**
 * What a position is worth and where it sits, from one snapshot.
 */
import {describeBins, valueOf, type BinRange} from '../client/liquidity.js';
import type {Pool} from '../client/pool.js';
import type {Position} from '../client/position.js';
import {fromAtoms} from '../client/price.js';

/** A position in human terms: range and prices, principal, unclaimed fees, credit and value. */
export type PositionSummary = {
  pool: string;
  position: string;
  owner: string;
  positionId: bigint;
  /** Slot the numbers are as of. */
  slot: number;
  /** Where the position's bins sit against the pool's price. `null` when it holds no bins. */
  range: BinRange | null;
  /** Liquidity in bins plus principal credit, in atoms and human units. */
  principal: {baseAtoms: bigint; quoteAtoms: bigint; base: string; quote: string};
  /** Earned swap fees not yet claimed. */
  unclaimedFees: {baseAtoms: bigint; quoteAtoms: bigint; base: string; quote: string};
  /** Principal held outside bins (after a move parked it). */
  principalCredit: {baseAtoms: bigint; quoteAtoms: bigint};
  /** Value of principal plus fees in quote units at the active bin's price. */
  valueInQuote: number;
  /** Rows the account holds and has room for; spare capacity is refundable rent. */
  rows: number;
  capacity: number;
  /** Rent held by the position account, returned when it closes. */
  rentLamports: bigint;
};

/** Summarise a position. `pool` must be the snapshot the position was loaded with (it holds the position's pages). */
export function describePosition(pool: Pool, position: Position): PositionSummary {
  const v = valueOf(pool, position);
  const value = {principalBase: v.principal.baseAtoms, principalQuote: v.principal.quoteAtoms, feeBaseWhole: v.fees.baseAtoms, feeQuoteWhole: v.fees.quoteAtoms};
  const range = describeBins(pool, position.bins);
  const price = range?.activePrice ?? describeBins(pool, [pool.state.active])!.activePrice;
  const human = (atoms: bigint, decimals: number) => Number(atoms) / 10 ** decimals;
  const baseTotal = value.principalBase + value.feeBaseWhole, quoteTotal = value.principalQuote + value.feeQuoteWhole;
  return {
    pool: pool.address.toBase58(), position: position.address.toBase58(), owner: position.owner.toBase58(), positionId: position.positionId, slot: pool.slot, range,
    principal: {baseAtoms: value.principalBase, quoteAtoms: value.principalQuote, base: fromAtoms(value.principalBase, pool.base.decimals), quote: fromAtoms(value.principalQuote, pool.quote.decimals)},
    unclaimedFees: {baseAtoms: value.feeBaseWhole, quoteAtoms: value.feeQuoteWhole, base: fromAtoms(value.feeBaseWhole, pool.base.decimals), quote: fromAtoms(value.feeQuoteWhole, pool.quote.decimals)},
    principalCredit: {baseAtoms: position.state.principalCredit.base, quoteAtoms: position.state.principalCredit.quote},
    valueInQuote: human(baseTotal, pool.base.decimals) * price + human(quoteTotal, pool.quote.decimals),
    rows: position.state.count, capacity: position.state.capacity, rentLamports: position.account.lamports,
  };
}
