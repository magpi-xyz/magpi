/**
 * Swaps.
 *
 * A quote and the swap built from it always use the same snapshot: the pool,
 * the pages the swap can fill and, for an Anchor Adaptive pool, the anchor's
 * accounts, all read at one slot. Reading the anchor a second time gives a
 * different state and a wrong quote.
 */
import type {AccountMeta, PublicKey} from '@solana/web3.js';
import {planExactIn, quoteSnapshot, swapFromSnapshot, type SnapshotContext} from '../../core/src/market.js';
import type {Reader} from './accounts.js';
import {requireHookExtras, requireRecordedDecimals, walletTokenAddresses, walletTokens} from './intent.js';
import {buildPlan, warning, type BuildOptions, type Plan} from './plan.js';
import {pageOfBin, swapPages, type FundedPages} from './directory.js';
import {loadPool, type LoadPoolOptions, type Pool, type PoolState} from './pool.js';
import {MagpiPlanError, planning} from './errors.js';
import {checkOptions, keysOf} from './options.js';

/** What a swap or a quote takes: the pool, the trader, the token sold and the amount. */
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

/** A swap quote from one snapshot: amounts, fees, price, bins crossed and, on an Anchor Adaptive pool, the anchor comparison. */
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

const SWAP_OPTIONS = keysOf<SwapInput>()(['pool', 'user', 'payer', 'sell', 'amountInAtoms', 'slippageBps', 'minAmountOutAtoms', 'wrapSol', 'unwrapSol', 'hookAccounts', 'microLamports', 'recentBlockhash', 'computeUnitLimit']);

function sellsBase(pool: Pool, sell: SwapInput['sell']): boolean {
  if (sell === 'base') return true;
  if (sell === 'quote') return false;
  if (sell.equals(pool.base.mint)) return true;
  if (sell.equals(pool.quote.mint)) return false;
  throw new Error(`${sell.toBase58()} is not a token of this pool`);
}

function quoteFrom(pool: Pool, input: SwapInput): SwapQuote & {context: SnapshotContext} {
  const buyBase = !sellsBase(pool, input.sell);
  if (typeof input.amountInAtoms !== 'bigint' || input.amountInAtoms <= 0n) throw new Error('amountInAtoms must be a positive bigint');
  const slippageBps = input.slippageBps ?? 50;
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) throw new Error('slippageBps must be a whole number from 0 to 10000');
  if (input.minAmountOutAtoms !== undefined && (typeof input.minAmountOutAtoms !== 'bigint' || input.minAmountOutAtoms < 0n)) throw new Error('minAmountOutAtoms must be a bigint of token atoms, 0 or more');
  if (!pool.state.swapsEnabled) throw new MagpiPlanError('Paused', 'The swap');
  requireRecordedDecimals(pool, 'The swap');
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
  // The swap needs only the pages it actually crosses: from the active bin to where it ends.
  // Every page carried costs 33 bytes and a write lock, and a pool can have many funded pages.
  const from = pageOfBin(Math.min(pool.state.active, quote.activeId)), to = pageOfBin(Math.max(pool.state.active, quote.activeId));
  // One further page in the direction of travel is kept too: if liquidity near the end of the
  // crossed pages is taken before the swap lands, it can continue instead of failing.
  const indexes = pool.context.pages.map(page => page.data.readInt16LE(40));
  const beyond = buyBase ? Math.min(...indexes.filter(i => i > to), Infinity) : Math.max(...indexes.filter(i => i < from), -Infinity);
  const crossed = pool.context.pages.filter(page => { const index = page.data.readInt16LE(40); return (index >= from && index <= to) || index === beyond; });
  let context: SnapshotContext = pool.context;
  if (crossed.length > 0 && crossed.length < pool.context.pages.length) {
    try {
      const trimmed = quoteSnapshot({...pool.context, pages: crossed, buyBase, input: exact.input, minAmountOut: 0n});
      if (trimmed.amountOut === quote.amountOut && trimmed.fee === quote.fee && trimmed.activeId === quote.activeId) context = {...pool.context, pages: crossed};
    } catch { /* keep every page */ }
  }
  return {
    context,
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

/**
 * The pages this swap can fill, nearest the price first: bids when selling
 * base, asks when buying it. Only the nearest `limit` are read: a pool can
 * have hundreds of funded pages, and a swap rarely crosses more than a few.
 */
const pagesForSwap = (input: SwapInput, limit: number) => (state: PoolState, funded: FundedPages): number[] => {
  const buyBase = !(input.sell === 'base' || (input.sell !== 'quote' && input.sell.equals(state.baseMint)));
  const pages = swapPages(funded, state.active, buyBase);
  return buyBase ? pages.slice(0, limit) : pages.slice(-limit);
};
const NEAR_PAGES = 8, FAR_PAGES = 64;
/** Read the nearest pages and quote; when the amount runs past them, read further once. */
async function snapshotAndQuote(connection: Reader, input: SwapInput, extra?: LoadPoolOptions['extra']) {
  for (const limit of [NEAR_PAGES, FAR_PAGES]) {
    const pool = await loadPool(connection, input.pool, {pages: pagesForSwap(input, limit), ...(extra ? {extra} : {})});
    try { return {pool, quoted: quoteFrom(pool, input)}; }
    catch (error) {
      const more = swapPages(pool.funded, pool.state.active, !sellsBase(pool, input.sell)).length > pool.pages.size;
      if (!(error instanceof MagpiPlanError && error.code === 'Exhausted' && more && limit === NEAR_PAGES)) throw error;
    }
  }
  throw new Error('unreachable');
}

/** Quote a swap from one coherent snapshot. Returns the snapshot so a swap can be built from the same state. */
export async function quoteSwap(connection: Reader, input: SwapInput): Promise<{quote: SwapQuote; pool: Pool}> {
  checkOptions(input, SWAP_OPTIONS, 'quote');
  const {pool, quoted: {context: _context, ...quote}} = await snapshotAndQuote(connection, input);
  return {quote, pool};
}

/**
 * Plan a swap: quote and instruction from the same snapshot, with the
 * trader's token accounts created and SOL wrapped in the same transaction.
 */
export async function planSwap(connection: Reader, input: SwapInput): Promise<Plan<SwapQuote>> {
  checkOptions(input, SWAP_OPTIONS, 'plan.swap');
  const payer = input.payer ?? input.user;
  const {pool, quoted: {context, ...quote}} = await snapshotAndQuote(connection, input,
    state => { const keys = walletTokenAddresses({base: {mint: state.baseMint, program: state.baseProgram}, quote: {mint: state.quoteMint, program: state.quoteProgram}}, input.user); return [keys.base, keys.quote]; });
  const keys = walletTokenAddresses(pool, input.user);
  const wallet = walletTokens({
    pool, owner: input.user, payer,
    existing: {base: pool.extras.get(keys.base.toBase58()) ?? null, quote: pool.extras.get(keys.quote.toBase58()) ?? null},
    spend: quote.buyBase ? {base: 0n, quote: quote.amountInAtoms} : {base: quote.amountInAtoms, quote: 0n},
    wrapSol: input.wrapSol, unwrapSol: input.unwrapSol,
  });
  await requireHookExtras(connection, pool, input.hookAccounts ?? [], 'The swap');
  const {instruction} = planning('The swap', () => swapFromSnapshot({...context, buyBase: quote.buyBase, input: quote.amountInAtoms, minAmountOut: quote.minAmountOutAtoms}, input.user, wallet.base.recipient, wallet.quote.recipient, input.hookAccounts ?? []));
  const warnings = [...wallet.warnings];
  if (quote.residualAtoms > 0n) warnings.push(warning('swapResidual', `${quote.residualAtoms} atoms of the offer cannot be used at a bin boundary and stay in the wallet; the swap submits ${quote.amountInAtoms}.`));
  if (quote.anchor?.fallback) warnings.push(warning('anchorFallback', `This fill does not match the anchor: it is priced by the pool's own bins (${quote.anchor.targetShortfallAtoms} atoms below the anchor target).`));
  // A fee this large is never a typo-sized detail: say it, and why it happens.
  if (quote.effectiveFeeBps >= 100) warnings.push(warning('highFee', `The fee is ${(quote.effectiveFeeBps / 100).toFixed(2)}% of the input.${quote.anchor && !quote.anchor.fallback ? " On an Anchor Adaptive pool the fee rises until the fill matches what the anchor pays: the pool's own bins are priced better than the anchor right now, and the difference goes to the pool." : ''}`));
  return buildPlan({
    ...input, action: 'swap', payer, slot: pool.slot, groups: [[...wallet.before, instruction, ...wallet.after]],
    rent: {paidLamports: wallet.rentLamports, pageLamports: 0n, refundedLamports: wallet.refundLamports, newPages: []}, preview: quote, warnings,
  });
}
