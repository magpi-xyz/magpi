/**
 * Swaps.
 *
 * A quote and the swap built from it always use the same snapshot: the pool,
 * the pages the swap can fill and, for an Anchor Adaptive pool, the anchor's
 * accounts, all read at one slot. Reading the anchor a second time gives a
 * different state and a wrong quote.
 */
import type {AccountMeta, PublicKey} from '@solana/web3.js';
import {planExactIn, quoteSnapshot, swapFromSnapshot} from '../../core/src/market.js';
import type {Reader} from './accounts.js';
import {walletTokenAddresses, walletTokens} from './intent.js';
import {buildPlan, type BuildOptions, type Plan} from './plan.js';
import {swapPages, type FundedPages} from './directory.js';
import {loadPool, type Pool, type PoolState} from './pool.js';
import {planning} from './errors.js';

export type SwapInput = {
  pool: PublicKey;
  /** The trader. Signs the swap. */
  user: PublicKey;
  /** Pays fees and token-account rent. Defaults to the trader. */
  payer?: PublicKey;
  /** The token being sold: 'base', 'quote', or its mint. */
  sell: 'base' | 'quote' | PublicKey;
  /** Atoms of the sold token offered, including any issuer transfer fee. */
  amountInAtoms: bigint;
  /** Largest acceptable shortfall from the quoted output, in basis points. Default 50 (0.5%). */
  slippageBps?: number;
  /** Set the minimum output directly instead of deriving it from `slippageBps`. */
  minAmountOutAtoms?: bigint;
  /** Wrap native SOL when selling wrapped SOL. Default true. */
  wrapSol?: boolean;
  /** Close the wrapped-SOL account afterwards so the trader holds native SOL. Default: only when this plan had to create that account. */
  unwrapSol?: boolean;
  /** Token-2022 transfer-hook accounts, when a mint has an active hook. */
  hookAccounts?: AccountMeta[];
} & BuildOptions;

export type SwapQuote = {
  pool: PublicKey;
  /** Slot of the snapshot the quote was computed from. */
  slot: number;
  sellMint: PublicKey;
  buyMint: PublicKey;
  /** True when the swap buys the pool's base token (the price rises). */
  buyBase: boolean;
  /** Atoms to submit. Equals the offer unless `residualAtoms` is nonzero. */
  amountInAtoms: bigint;
  /** Atoms of the offer the pool cannot use at a bin boundary; they stay in the wallet. */
  residualAtoms: bigint;
  amountOutAtoms: bigint;
  minAmountOutAtoms: bigint;
  /** Total fee, charged in the SOLD token. `lpFeeAtoms + protocolFeeAtoms`. */
  feeAtoms: bigint;
  lpFeeAtoms: bigint;
  protocolFeeAtoms: bigint;
  feeMint: PublicKey;
  /** Fee as a share of the input, in basis points. */
  effectiveFeeBps: number;
  /** Average execution price in human units, quote per base. */
  price: number;
  activeBinBefore: number;
  activeBinAfter: number;
  binsCrossed: number;
  /** Anchor Adaptive pools: how the fill compares with the anchor at this snapshot. */
  anchor: null | {
    /** What the anchor would pay for this input, plus the pool's edge. The pool pays at least this unless `fallback`. */
    targetAtoms: bigint;
    /** True when the fill is priced by the pool's own bins and minimum fee instead of matching the anchor. */
    fallback: boolean;
    /** `targetAtoms - amountOutAtoms` when positive: how far the fill is below the anchor target. */
    targetShortfallAtoms: bigint;
  };
};

function sellsBase(pool: Pool, sell: SwapInput['sell']): boolean {
  if (sell === 'base') return true;
  if (sell === 'quote') return false;
  if (sell.equals(pool.base.mint)) return true;
  if (sell.equals(pool.quote.mint)) return false;
  throw new Error(`${sell.toBase58()} is not a token of this pool`);
}

function quoteFrom(pool: Pool, input: SwapInput): SwapQuote {
  const buyBase = !sellsBase(pool, input.sell);
  if (typeof input.amountInAtoms !== 'bigint' || input.amountInAtoms <= 0n) throw new Error('amountInAtoms must be a positive bigint');
  const slippageBps = input.slippageBps ?? 50;
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) throw new Error('slippageBps must be a whole number from 0 to 10000');
  if (pool.context.pages.length === 0) throw new Error(buyBase
    ? 'This pool has no base liquidity at or above its active bin: there is nothing to buy.'
    : 'This pool has no quote liquidity at or below its active bin: there are no bids to sell into.');
  const request = {...pool.context, buyBase, input: input.amountInAtoms, minAmountOut: 0n};
  // At a bin boundary a few atoms of an exact-in amount cannot be used; plan the usable amount first.
  const exact = planning('The swap', () => planExactIn(request));
  const quote = planning('The swap', () => quoteSnapshot({...request, input: exact.input}));
  const minAmountOutAtoms = input.minAmountOutAtoms ?? (quote.amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  const sold = buyBase ? pool.quote : pool.base, bought = buyBase ? pool.base : pool.quote;
  const baseAtoms = buyBase ? quote.amountOut : exact.input, quoteAtoms = buyBase ? exact.input : quote.amountOut;
  const price = baseAtoms === 0n ? 0 : (Number(quoteAtoms) / 10 ** pool.quote.decimals) / (Number(baseAtoms) / 10 ** pool.base.decimals);
  return {
    pool: pool.address, slot: pool.slot, sellMint: sold.mint, buyMint: bought.mint, buyBase,
    amountInAtoms: exact.input, residualAtoms: exact.residual, amountOutAtoms: quote.amountOut, minAmountOutAtoms,
    feeAtoms: quote.fee, lpFeeAtoms: quote.lpFee, protocolFeeAtoms: quote.protocolFee, feeMint: sold.mint,
    effectiveFeeBps: Number((quote.fee * 1_000_000n) / exact.input) / 100, price,
    activeBinBefore: pool.state.active, activeBinAfter: quote.activeId, binsCrossed: quote.binsCrossed,
    anchor: quote.anchorAdaptive ? {
      targetAtoms: quote.anchorAdaptive.target, fallback: quote.anchorAdaptive.fallback ?? false,
      targetShortfallAtoms: quote.anchorAdaptive.target > quote.amountOut ? quote.anchorAdaptive.target - quote.amountOut : 0n,
    } : null,
  };
}

/** The pages this swap can fill: bids when selling base, asks when buying it. */
const pagesForSwap = (input: SwapInput) => (state: PoolState, funded: FundedPages): number[] =>
  swapPages(funded, state.active, !(input.sell === 'base' || (input.sell !== 'quote' && input.sell.equals(state.baseMint))));

/** Quote a swap from one coherent snapshot. Returns the snapshot so a swap can be built from the same state. */
export async function quoteSwap(connection: Reader, input: SwapInput): Promise<{quote: SwapQuote; pool: Pool}> {
  const pool = await loadPool(connection, input.pool, {pages: pagesForSwap(input)});
  return {quote: quoteFrom(pool, input), pool};
}

/**
 * Plan a swap: quote and instruction from the same snapshot, with the
 * trader's token accounts created and SOL wrapped in the same transaction.
 */
export async function planSwap(connection: Reader, input: SwapInput): Promise<Plan<SwapQuote>> {
  const payer = input.payer ?? input.user;
  const pool = await loadPool(connection, input.pool, {
    pages: pagesForSwap(input),
    extra: state => { const keys = walletTokenAddresses({base: {mint: state.baseMint, program: state.baseProgram}, quote: {mint: state.quoteMint, program: state.quoteProgram}}, input.user); return [keys.base, keys.quote]; },
  });
  const quote = quoteFrom(pool, input);
  const keys = walletTokenAddresses(pool, input.user);
  const wallet = walletTokens({
    pool, owner: input.user, payer,
    existing: {base: pool.extras.get(keys.base.toBase58()) ?? null, quote: pool.extras.get(keys.quote.toBase58()) ?? null},
    spend: quote.buyBase ? {base: 0n, quote: quote.amountInAtoms} : {base: quote.amountInAtoms, quote: 0n},
    wrapSol: input.wrapSol, unwrapSol: input.unwrapSol,
  });
  const {instruction} = swapFromSnapshot({...pool.context, buyBase: quote.buyBase, input: quote.amountInAtoms, minAmountOut: quote.minAmountOutAtoms}, input.user, wallet.base.recipient, wallet.quote.recipient, input.hookAccounts ?? []);
  const warnings = [...wallet.warnings];
  if (quote.residualAtoms > 0n) warnings.push(`${quote.residualAtoms} atoms of the offer cannot be used at a bin boundary and stay in the wallet; the swap submits ${quote.amountInAtoms}.`);
  if (quote.anchor?.fallback) warnings.push(`This fill does not match the anchor: it is priced by the pool's own bins (${quote.anchor.targetShortfallAtoms} atoms below the anchor target).`);
  if (!pool.state.swapsEnabled) warnings.push('Swaps are paused on this pool; the transaction will fail.');
  return buildPlan({
    ...input, action: 'swap', payer, slot: pool.slot, groups: [[...wallet.before, instruction, ...wallet.after]],
    rent: {paidLamports: wallet.rentLamports, pageLamports: 0n, refundedLamports: wallet.refundLamports, newPages: []}, preview: quote, warnings,
  });
}
