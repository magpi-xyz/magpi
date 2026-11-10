/**
 * Liquidity-provider flows.
 *
 * Each function reads what it needs at one slot, plans with the SDK's
 * rent-minimal composites, and returns a `Plan`. The rules every flow follows:
 *
 * - One transaction. Token-account setup, storage, the Magpi instruction and
 *   any cleanup travel together, so the flow lands entirely or not at all.
 *   A second transaction appears only when the packet size forces it.
 * - The fewest instructions. A re-range is one `move_liquidity`, never a
 *   withdraw and reopen.
 * - Exact storage. Pages and the position grow by exactly what the action
 *   fills and the position shrinks back in the same transaction; page rent is
 *   never refunded, so nothing is created that receives no liquidity.
 */
import type {AccountMeta, PublicKey} from '@solana/web3.js';
import {movePageIds, pageAddress, planShapeMove, positionAddress, previewSelectedOwner} from '../../core/src/market.js';
import type {PageSnapshot} from '../../core/src/exact-storage.js';
import {planOwnerExit} from '../../core/src/exit.js';
import {decodePosition} from '../../core/src/state.js';
import {planDeposit as corePlanDeposit, planOpenPosition as corePlanOpenPosition, planPartialWithdraw, planRecentre, planSettleFees, type PreviewContext} from '../../core/src/rent-minimal.js';
import {ComputeBudgetProgram} from '@solana/web3.js';
import type {TargetBin} from '../../core/src/market.js';
import type {Reader} from './accounts.js';
import {pagesOfBins} from './directory.js';
import {requireTokenContext, resolveRange, shapeOrdinal, targetsFor, walletTokenAddresses, walletTokens, type RangeInput, type Shape} from './intent.js';
import {buildPlan, type BuildOptions, type Plan, type RentSummary} from './plan.js';
import {contextForPages, loadPool, type Pool, type PoolState} from './pool.js';
import {isAbsentAccount, loadPosition, type Position} from './position.js';
import {binFromPrice, binPrice} from './price.js';
import {planning} from './errors.js';

const U64_MAX = (1n << 64n) - 1n;

/** Inputs every liquidity flow shares. */
export type LiquidityCommon = {
  pool: PublicKey;
  owner: PublicKey;
  /** Pays rent and fees and must sign. Defaults to the owner. */
  payer?: PublicKey;
  /** Refuse the plan if it would pay more rent than this. Default: no cap (the plan reports the rent). */
  maxRentLamports?: bigint;
  /** Token-2022 pools only: the transfer context from `resolveTokenContext`. */
  tokenContext?: AccountMeta[];
} & BuildOptions;

/** A set of bins with their human prices (quote per base). */
export type BinRange = {
  lowerBin: number; upperBin: number; binCount: number;
  lowerPrice: number; upperPrice: number;
  activeBin: number; activePrice: number;
  /** True when the pool's active bin lies inside the range. */
  inRange: boolean;
};

export function describeBins(pool: Pool, bins: readonly number[], activeBin = pool.state.active): BinRange | null {
  if (bins.length === 0) return null;
  const lowerBin = Math.min(...bins), upperBin = Math.max(...bins);
  return {
    lowerBin, upperBin, binCount: bins.length, lowerPrice: binPrice(pool, lowerBin), upperPrice: binPrice(pool, upperBin),
    activeBin, activePrice: binPrice(pool, activeBin), inRange: activeBin >= lowerBin && activeBin <= upperBin,
  };
}

const previewContext = (pool: Pool): PreviewContext => {
  const {market: _market, pages: _pages, ...rest} = pool.context;
  return rest;
};

function pageSnapshots(pool: Pool, pageIds: readonly number[]): PageSnapshot[] {
  return pageIds.map(pageIndex => {
    if (!pool.pages.has(pageIndex)) throw new Error(`Page ${pageIndex} was not loaded with this snapshot`);
    return {pageIndex, account: pool.pages.get(pageIndex) ?? null};
  });
}

type CoreRent = {pageLamports: bigint; positionRefundLamports: bigint; totalPaidLamports: bigint};
type CorePages = {pages: {pageIndex: number; action: string}[]} | null | undefined;

function rentSummary(rent: CoreRent, pages: CorePages, wallet: {rentLamports: bigint; refundLamports: bigint} = {rentLamports: 0n, refundLamports: 0n}): RentSummary {
  return {
    paidLamports: rent.totalPaidLamports + wallet.rentLamports,
    pageLamports: rent.pageLamports,
    refundedLamports: rent.positionRefundLamports + wallet.refundLamports,
    newPages: (pages?.pages ?? []).filter(page => page.action === 'create').map(page => page.pageIndex),
  };
}

function storageWarnings(rent: RentSummary, sizingNote: string | null | undefined, unplaced: readonly number[] = []): string[] {
  const warnings: string[] = [];
  if (rent.newPages.length) warnings.push(`Creates bin page${rent.newPages.length > 1 ? 's' : ''} ${rent.newPages.join(', ')}. Page rent (${rent.pageLamports} lamports in this plan) is never refunded; a range on existing pages avoids it.`);
  if (sizingNote) warnings.push(sizingNote);
  if (unplaced.length) warnings.push(`Bins ${Math.min(...unplaced)}..${Math.max(...unplaced)} (${unplaced.length}) receive nothing at the current price with these amounts; no storage is paid for them.`);
  return warnings;
}

const isPriceRange = (range: RangeInput | undefined): boolean => range !== undefined && 'lowerPrice' in range;
const walletKeys = (state: PoolState, owner: PublicKey) => {
  const keys = walletTokenAddresses({base: {mint: state.baseMint, program: state.baseProgram}, quote: {mint: state.quoteMint, program: state.quoteProgram}}, owner);
  return [keys.base, keys.quote];
};
const walletAccounts = (pool: Pool, owner: PublicKey) => {
  const keys = walletTokenAddresses(pool, owner);
  return {base: pool.extras.get(keys.base.toBase58()) ?? null, quote: pool.extras.get(keys.quote.toBase58()) ?? null};
};
/** Token decimals are needed before bins can be chosen from prices: one extra read, only for price ranges. */
const tokensFor = async (connection: Reader, pool: PublicKey, range: RangeInput | undefined) => (isPriceRange(range) ? loadPool(connection, pool, {pages: 'none'}) : null);

// ------------------------------------------------------------------ open

export type OpenPositionInput = LiquidityCommon & {
  /** Default: the lowest position id (0..7) the owner does not use in this pool. */
  positionId?: bigint;
  range: RangeInput;
  /** Default `spot`. */
  shape?: Shape | readonly TargetBin[];
  /** The most base and quote atoms that may leave the wallet. Bins above the active bin take base, bins below take quote. */
  maxBaseAtoms: bigint;
  maxQuoteAtoms: bigint;
  /** How many bins the active bin may have moved by when the transaction lands. Default 0: it must not have moved. */
  slippageBins?: number;
  /** Wrap native SOL for a wrapped-SOL side by exactly the shortfall. Default true. */
  wrapSol?: boolean;
  /** Allow creating a page that receives no liquidity (pays rent for nothing). Default false. */
  allowEmptyPages?: boolean;
};

export type DepositPreview = {
  positionId: bigint;
  position: PublicKey;
  /** The bins that receive liquidity. */
  range: BinRange | null;
  /** Atoms that leave the wallet. */
  deposit: {baseAtoms: bigint; quoteAtoms: bigint};
  /** Rows the position holds after the deposit. */
  positionRows: number;
  /** Requested bins that receive nothing at the current price. */
  unplacedBins: number[];
};

function depositPreview(pool: Pool, owner: PublicKey, positionId: bigint, core: ReturnType<typeof corePlanOpenPosition>): DepositPreview {
  const rows = core.preview?.rows ?? [];
  const placed = rows.filter(row => row.shares > 0n).map(row => row.id);
  const debit = (delta: bigint | undefined) => (delta !== undefined && delta > 0n ? delta : 0n);
  return {
    positionId, position: positionAddress(pool.address, owner, positionId),
    range: describeBins(pool, placed),
    deposit: {baseAtoms: debit(core.preview?.walletBaseDelta), quoteAtoms: debit(core.preview?.walletQuoteDelta)},
    positionRows: core.rows.requiredRows, unplacedBins: core.previewUnplacedTargets,
  };
}

/**
 * Open a position and fund it, in one transaction: token accounts if missing,
 * wrapped SOL if needed, exactly the page slots and position rows the deposit
 * fills, then the deposit.
 */
export async function planOpenPosition(connection: Reader, input: OpenPositionInput): Promise<Plan<DepositPreview>> {
  const payer = input.payer ?? input.owner;
  const tokens = await tokensFor(connection, input.pool, input.range);
  const candidates = input.positionId === undefined ? Array.from({length: 8}, (_, i) => BigInt(i)) : [input.positionId];
  const pool = await loadPool(connection, input.pool, {
    ...(tokens ? {anchor: tokens.anchor} : {}),
    pages: state => pagesOfBins(resolveRange(input.range, state, tokens ?? undefined)),
    extra: state => [...walletKeys(state, input.owner), ...candidates.map(id => positionAddress(input.pool, input.owner, id))],
  });
  const at = (id: bigint) => pool.extras.get(positionAddress(input.pool, input.owner, id).toBase58()) ?? null;
  const positionId = candidates.find(id => isAbsentAccount(at(id)));
  if (positionId === undefined) throw new Error(input.positionId === undefined ? 'Position ids 0..7 are all in use in this pool; pass a positionId' : `Position ${input.positionId} already exists in this pool; use deposit to add to it`);
  const bins = resolveRange(input.range, pool.state, pool);
  const wallet = walletTokens({pool, owner: input.owner, payer, existing: walletAccounts(pool, input.owner), spend: {base: input.maxBaseAtoms, quote: input.maxQuoteAtoms}, wrapSol: input.wrapSol});
  const core = planning('Opening the position', () => corePlanOpenPosition({
    owner: input.owner, payer, market: pool.context.market, positionId, base: wallet.base, quote: wallet.quote, tokenContext: requireTokenContext(pool, input.tokenContext),
    targets: targetsFor(input.shape, bins, pool.state.active), expectedActiveBinId: pool.state.active, maxActiveBinSlippage: input.slippageBins ?? 0,
    maximumBase: input.maxBaseAtoms, maximumQuote: input.maxQuoteAtoms, pages: pageSnapshots(pool, pagesOfBins(bins)),
    rentForBytes: pool.rentForBytes, maximumRentLamports: input.maxRentLamports ?? U64_MAX, snapshot: previewContext(pool),
    existingPosition: at(positionId), allowEmptyPages: input.allowEmptyPages,
  }));
  const rent = rentSummary(core.rent, core.pages, wallet);
  return buildPlan({
    ...input, action: 'openPosition', payer, slot: pool.slot, groups: [[...wallet.before, ...core.instructions, ...wallet.after]], rent,
    preview: depositPreview(pool, input.owner, positionId, core),
    warnings: [...wallet.warnings, ...storageWarnings(rent, core.sizingNote, core.previewUnplacedTargets)],
  });
}

// ------------------------------------------------------------------ deposit

export type DepositInput = LiquidityCommon & {
  positionId: bigint;
  /** Default: the bins the position already holds (no new storage). */
  range?: RangeInput;
  shape?: Shape | readonly TargetBin[];
  maxBaseAtoms: bigint;
  maxQuoteAtoms: bigint;
  slippageBins?: number;
  wrapSol?: boolean;
  allowEmptyPages?: boolean;
};

/** Add liquidity to an existing position in one transaction, growing storage only for bins it does not hold yet. */
export async function planDeposit(connection: Reader, input: DepositInput): Promise<Plan<DepositPreview>> {
  const payer = input.payer ?? input.owner;
  const tokens = await tokensFor(connection, input.pool, input.range);
  const binsOf = (state: PoolState, held: number[]) => (input.range ? resolveRange(input.range, state, tokens ?? undefined) : held);
  const {pool, position} = await loadPosition(connection, input, {
    pages: (state, loaded) => pagesOfBins(binsOf(state, (loaded?.rows ?? []).map(row => row.id))),
    extra: state => walletKeys(state, input.owner),
  });
  if (!position) throw new Error(`Position ${input.positionId} does not exist in this pool; open it first`);
  const bins = input.range ? resolveRange(input.range, pool.state, pool) : position.bins;
  if (bins.length === 0) throw new Error('The position holds no bins; give a range to deposit into');
  const wallet = walletTokens({pool, owner: input.owner, payer, existing: walletAccounts(pool, input.owner), spend: {base: input.maxBaseAtoms, quote: input.maxQuoteAtoms}, wrapSol: input.wrapSol});
  const core = planning('The deposit', () => corePlanDeposit({
    owner: input.owner, payer, market: pool.context.market, positionId: input.positionId, position: position.account, base: wallet.base, quote: wallet.quote,
    tokenContext: requireTokenContext(pool, input.tokenContext), targets: targetsFor(input.shape, bins, pool.state.active),
    expectedActiveBinId: pool.state.active, maxActiveBinSlippage: input.slippageBins ?? 0, maximumBase: input.maxBaseAtoms, maximumQuote: input.maxQuoteAtoms,
    pages: pageSnapshots(pool, pagesOfBins(bins)), rentForBytes: pool.rentForBytes, maximumRentLamports: input.maxRentLamports ?? U64_MAX,
    snapshot: previewContext(pool), allowEmptyPages: input.allowEmptyPages,
  }));
  const rent = rentSummary(core.rent, core.pages, wallet);
  return buildPlan({
    ...input, action: 'deposit', payer, slot: pool.slot, groups: [[...wallet.before, ...core.instructions, ...wallet.after]], rent,
    preview: depositPreview(pool, input.owner, input.positionId, core),
    warnings: [...wallet.warnings, ...storageWarnings(rent, core.sizingNote, core.previewUnplacedTargets)],
  });
}

// ------------------------------------------------------------------ recentre

export type RecentreInput = LiquidityCommon & {
  positionId: bigint;
  /** Where the range is centred. Default: the pool's active bin. */
  centre?: {bin: number} | {price: number | string; inverse?: boolean};
  /** The new bins. `below`/`above` are counted from the centre. Default: as many bins as the position holds now, split evenly around the centre. */
  range?: RangeInput;
  /** Default `spot`. */
  shape?: Shape;
  /**
   * Also move the pool's active bin to the centre, in the same instruction.
   * For a liquidity provider whose pool price has gone stale: it re-prices the
   * position without leaving a stale quote for an arbitrageur. It succeeds only
   * when no other liquidity sits between the active bin and the centre.
   * Default false.
   */
  syncPoolPrice?: boolean;
  /** Reinvest the position's earned fees into the new range in the same instruction. Default false. */
  compoundFees?: boolean;
  /** Ignored with `syncPoolPrice` (a synchronized move takes the exact active bin). Default 0. */
  slippageBins?: number;
  allowEmptyPages?: boolean;
};

export type RecentrePreview = {
  positionId: bigint;
  position: PublicKey;
  from: BinRange | null;
  /** The bins that hold liquidity after the move. */
  to: BinRange | null;
  /** The bins asked for. Bins on a side the position has nothing to place in stay empty and cost no rent. */
  requested: BinRange | null;
  /** The pool's active bin before and after (they differ only with `syncPoolPrice`). */
  activeBinBefore: number;
  activeBinAfter: number;
  /** Atoms placed into the new bins. No token leaves the pool's vaults. */
  moved: {baseAtoms: bigint; quoteAtoms: bigint};
  /** Atoms no new bin could take, kept in the position as principal credit. */
  parked: {baseAtoms: bigint; quoteAtoms: bigint};
  compounded: {baseAtoms: bigint; quoteAtoms: bigint};
  positionRows: number;
};

/**
 * Move a whole position to a new range with one `move_liquidity`: no token
 * leaves the pool, no position is closed or reopened, and storage is resized
 * to exactly the new range in the same transaction.
 */
export async function planRecentrePosition(connection: Reader, input: RecentreInput): Promise<Plan<RecentrePreview>> {
  const payer = input.payer ?? input.owner;
  const needTokens = isPriceRange(input.range) || (input.centre !== undefined && 'price' in input.centre);
  const tokens = needTokens ? await loadPool(connection, input.pool, {pages: 'none'}) : null;
  const shape = shapeOrdinal(input.shape ?? 'spot');
  const design = (state: PoolState, held: number[]) => {
    const centre = input.centre === undefined ? state.active : 'bin' in input.centre ? input.centre.bin
      : binFromPrice({base: tokens!.base, quote: tokens!.quote, state}, input.centre.price, 'nearest', {inverse: input.centre.inverse});
    const below = Math.floor((held.length - 1) / 2);
    const targets = input.range ? resolveRange(input.range, {active: centre, step: state.step}, tokens ?? undefined) : resolveRange({below, above: held.length - 1 - below, centre}, state);
    const sync = input.syncPoolPrice && centre !== state.active ? {targetActiveBinId: centre} : undefined;
    return {centre, targets, sync};
  };
  const {pool, position} = await loadPosition(connection, input, {
    pages: (state, loaded, _funded, poolAccount) => {
      const held = (loaded?.rows ?? []).map(row => row.id);
      if (held.length === 0) return [];
      const {targets, sync} = design(state, held);
      const request = planShapeMove({...(sync ? {sync} : {}), expectedActiveBinId: state.active, maxActiveBinSlippage: 0, active: state.active, sourceIds: held, targetIds: targets, fractionPpm: 1_000_000, shape});
      return movePageIds({...request, market: poolAccount, binStepBps: state.step});
    },
  });
  if (!position) throw new Error(`Position ${input.positionId} does not exist in this pool`);
  if (position.bins.length === 0) throw new Error('The position holds no liquidity to move; deposit instead');
  const {centre, targets, sync} = design(pool.state, position.bins);
  const request = planShapeMove({...(sync ? {sync} : {}), expectedActiveBinId: pool.state.active, maxActiveBinSlippage: 0, active: pool.state.active, sourceIds: position.bins, targetIds: targets, fractionPpm: 1_000_000, shape});
  const envelope = movePageIds({...request, market: pool.context.market, binStepBps: pool.state.step});
  let core: ReturnType<typeof planRecentre>;
  try {
    core = planning('The move', () => planRecentre({
      owner: input.owner, payer, market: pool.context.market, position: position.account, positionId: input.positionId, expectedActiveBinId: pool.state.active,
      targetBinIds: targets, shape, ...(sync ? {syncActiveBinId: centre} : {maxActiveBinSlippage: input.slippageBins ?? 0}), compoundFees: input.compoundFees ?? false,
      pages: pageSnapshots(pool, envelope), rentForBytes: pool.rentForBytes, maximumRentLamports: input.maxRentLamports ?? U64_MAX, snapshot: previewContext(pool),
      allowEmptyPages: input.allowEmptyPages,
    }));
  } catch (error) {
    if (sync) throw new Error(`The move to bin ${centre} with a pool price sync does not preview (${(error as Error).message}). A sync needs the exact live active bin and no other liquidity between bin ${pool.state.active} and bin ${centre}; without syncPoolPrice the position still moves.`, {cause: error});
    throw error;
  }
  const rent = rentSummary(core.rent, core.pages);
  const preview = core.preview!;
  const activeAfter = preview.activeAfter;
  // The bins that hold liquidity after the move (a side with nothing to place stays empty).
  const binsAfter = decodePosition({key: position.address, owner: position.account.owner, data: preview.positionAfter}).rows.map(row => row.id);
  return buildPlan({
    ...input, action: 'recentre', payer, slot: pool.slot, groups: [core.instructions], rent,
    preview: {
      positionId: input.positionId, position: position.address, from: describeBins(pool, position.bins), to: describeBins(pool, binsAfter, activeAfter), requested: describeBins(pool, targets, activeAfter),
      activeBinBefore: pool.state.active, activeBinAfter: activeAfter,
      moved: {baseAtoms: preview.baseMoved, quoteAtoms: preview.quoteMoved}, parked: {baseAtoms: preview.baseParked, quoteAtoms: preview.quoteParked},
      compounded: {baseAtoms: preview.baseFeesCompounded, quoteAtoms: preview.quoteFeesCompounded}, positionRows: core.previewRows ?? core.rows.requiredRows,
    },
    warnings: [
      ...storageWarnings(rent, core.sizingNote),
      ...(preview.baseParked + preview.quoteParked > 0n ? ['Part of the position could not be placed in the new range and stays in the position as principal credit; withdraw it or move it into bins later.'] : []),
    ],
  });
}

// ------------------------------------------------------------------ withdraw

export type WithdrawInput = LiquidityCommon & {
  positionId: bigint;
  /** Default: every bin the position holds. */
  bins?: readonly number[];
  /** Share of each selected bin to withdraw, in percent (0 < percent <= 100, up to 4 decimals). Default 100. */
  percent?: number;
  /** Fail unless at least this much reaches the wallet. Default 0. */
  minBaseAtoms?: bigint;
  minQuoteAtoms?: bigint;
  /** Close the wrapped-SOL account afterwards so the owner holds native SOL. Default: only when this plan had to create that account. */
  unwrapSol?: boolean;
};

export type PositionValue = {
  /** Liquidity in bins plus principal credit. */
  principal: {baseAtoms: bigint; quoteAtoms: bigint};
  /** Earned swap fees not yet claimed. */
  fees: {baseAtoms: bigint; quoteAtoms: bigint};
};

export type WithdrawPreview = {
  positionId: bigint;
  position: PublicKey;
  /** The bins being withdrawn from. */
  range: BinRange | null;
  rows: {bin: number; shares: bigint; allShares: boolean}[];
  /** The whole position's value before the withdrawal. Simulate for the exact amounts paid. */
  positionBefore: PositionValue;
  positionRowsAfter: number;
};

function valueOf(pool: Pool, position: Position): PositionValue {
  const v = planning('Valuing the position', () => previewSelectedOwner(contextForPages(pool, pagesOfBins(position.bins)), position.owner, [{id: position.positionId, account: position.account}]));
  return {principal: {baseAtoms: v.principalBase, quoteAtoms: v.principalQuote}, fees: {baseAtoms: v.feeBaseWhole, quoteAtoms: v.feeQuoteWhole}};
}

/**
 * Withdraw part of a position in one transaction and shrink the position to the
 * rows that remain, which refunds their rent. To withdraw everything, claim the
 * fees and reclaim the whole position rent, use `planExitPosition`.
 */
export async function planWithdraw(connection: Reader, input: WithdrawInput): Promise<Plan<WithdrawPreview>> {
  const payer = input.payer ?? input.owner;
  const percent = input.percent ?? 100;
  const ppm = Math.round(percent * 10_000);
  if (!(percent > 0) || percent > 100 || Math.abs(ppm - percent * 10_000) > 1e-6) throw new Error('percent must be above 0, at most 100, with at most 4 decimals');
  const {pool, position} = await loadPosition(connection, input, {extra: state => walletKeys(state, input.owner)});
  if (!position) throw new Error(`Position ${input.positionId} does not exist in this pool`);
  const held = new Map(position.state.rows.map(row => [row.id, row.shares]));
  const selected = [...new Set(input.bins ?? position.bins)].sort((a, b) => a - b);
  for (const id of selected) if (!held.has(id)) throw new Error(`The position does not hold bin ${id}`);
  const rows = selected.map(id => ({id, shares: (held.get(id)! * BigInt(ppm)) / 1_000_000n})).filter(row => row.shares > 0n);
  if (rows.length === 0) throw new Error('Nothing to withdraw: the selected share of every bin rounds to zero');
  const wallet = walletTokens({pool, owner: input.owner, payer, existing: walletAccounts(pool, input.owner), spend: {base: 0n, quote: 0n}, unwrapSol: input.unwrapSol});
  const core = planning('The withdrawal', () => planPartialWithdraw({
    owner: input.owner, market: pool.address, positionId: input.positionId, base: wallet.base, quote: wallet.quote, tokenContext: requireTokenContext(pool, input.tokenContext),
    pages: pagesOfBins(rows.map(row => row.id)).map(page => pageAddress(pool.address, page)), rows,
    minimumNetBase: input.minBaseAtoms ?? 0n, minimumNetQuote: input.minQuoteAtoms ?? 0n, position: position.account, rentForBytes: pool.rentForBytes,
  }));
  const everything = rows.length === position.bins.length && ppm === 1_000_000;
  return buildPlan({
    ...input, action: 'withdraw', payer, slot: pool.slot, groups: [[...wallet.before, ...core.instructions, ...wallet.after]],
    rent: rentSummary(core.rent, null, wallet),
    preview: {
      positionId: input.positionId, position: position.address, range: describeBins(pool, rows.map(row => row.id)),
      rows: rows.map(row => ({bin: row.id, shares: row.shares, allShares: row.shares === held.get(row.id)})),
      positionBefore: valueOf(pool, position), positionRowsAfter: core.rows.requiredRows,
    },
    warnings: [...wallet.warnings, ...(everything ? ['This withdraws all liquidity but leaves the position open with its earned fees. Use exit to claim the fees and reclaim the position rent in the same transaction.'] : [])],
  });
}

// ------------------------------------------------------------------ fees

export type SettleFeesInput = LiquidityCommon & {
  positionId: bigint;
  /** Pay earned fees to the wallet: both tokens (true), one token, or none (false). Default true. */
  claim?: boolean | 'base' | 'quote';
  /** First reinvest earned fees into the bins the position holds; the claim then pays only what was not reinvested. Default false. */
  compound?: boolean;
  slippageBins?: number;
  unwrapSol?: boolean;
};

export type SettleFeesPreview = {
  positionId: bigint;
  position: PublicKey;
  range: BinRange | null;
  /** Earned fees before this plan. With `compound`, the part the bins can take is reinvested and the rest is claimed. */
  feesBefore: {baseAtoms: bigint; quoteAtoms: bigint};
  order: ('compound_fees' | 'claim_swap_fee')[];
};

/** Reinvest and/or claim a position's earned swap fees in one transaction. */
export async function planSettlePositionFees(connection: Reader, input: SettleFeesInput): Promise<Plan<SettleFeesPreview>> {
  const payer = input.payer ?? input.owner;
  const claim = input.claim ?? true, compound = input.compound ?? false;
  if (!claim && !compound) throw new Error('Nothing to do: set claim and/or compound');
  const {pool, position} = await loadPosition(connection, input, {extra: state => walletKeys(state, input.owner)});
  if (!position) throw new Error(`Position ${input.positionId} does not exist in this pool`);
  if (compound && position.bins.length === 0) throw new Error('The position holds no bins to compound into');
  const wallet = walletTokens({pool, owner: input.owner, payer, existing: walletAccounts(pool, input.owner), spend: {base: 0n, quote: 0n}, unwrapSol: input.unwrapSol, ...(claim === 'base' || claim === 'quote' ? {only: claim} : {})});
  const core = planning('Settling fees', () => planSettleFees({
    owner: input.owner, payer, market: pool.context.market, positionId: input.positionId, position: position.account, base: wallet.base, quote: wallet.quote,
    tokenContext: requireTokenContext(pool, input.tokenContext), pages: pageSnapshots(pool, pagesOfBins(position.bins)),
    rentForBytes: pool.rentForBytes, maximumRentLamports: input.maxRentLamports ?? U64_MAX,
    ...(compound ? {compound: {sourceBinIds: position.bins, targets: position.bins.map(id => ({id, weight: 1})), expectedActiveBinId: pool.state.active, maxActiveBinSlippage: input.slippageBins ?? 0}} : {}),
    ...(claim ? {claim: {ids: 'held' as const, ...(claim === true ? {} : {side: claim})}} : {}),
  }));
  const before = claim ? wallet.before : [], after = claim ? wallet.after : [];
  return buildPlan({
    ...input, action: 'settleFees', payer, slot: pool.slot, groups: [[...before, ...core.instructions, ...after]],
    rent: rentSummary(core.rent, core.compound?.pages, claim ? wallet : undefined),
    preview: {positionId: input.positionId, position: position.address, range: describeBins(pool, position.bins), feesBefore: valueOf(pool, position).fees, order: core.order},
    warnings: claim ? wallet.warnings : [],
  });
}

// ------------------------------------------------------------------ exit

export type ExitInput = LiquidityCommon & {
  positionId: bigint;
  /** Fail unless at least this much principal reaches the wallet. Default 0. */
  minBaseAtoms?: bigint;
  minQuoteAtoms?: bigint;
  unwrapSol?: boolean;
};

export type ExitPreview = {
  positionId: bigint;
  position: PublicKey;
  range: BinRange | null;
  /** What the position holds before the exit; all of it is paid to the wallet. */
  value: PositionValue;
  /** Lamports returned when the position account closes. */
  positionRentLamports: bigint;
};

/**
 * Leave a position entirely: withdraw all liquidity and principal credit,
 * claim every fee, close the position and get its rent back. One transaction
 * for positions of up to about 64 bins; larger positions are staged in order.
 */
export async function planExitPosition(connection: Reader, input: ExitInput): Promise<Plan<ExitPreview>> {
  const payer = input.payer ?? input.owner;
  const {pool, position} = await loadPosition(connection, input, {extra: state => walletKeys(state, input.owner)});
  if (!position) throw new Error(`Position ${input.positionId} does not exist in this pool`);
  const wallet = walletTokens({pool, owner: input.owner, payer, existing: walletAccounts(pool, input.owner), spend: {base: 0n, quote: 0n}, unwrapSol: input.unwrapSol});
  const tokenContext = requireTokenContext(pool, input.tokenContext);
  const core = planning('The exit', () => planOwnerExit({
    owner: input.owner, feePayer: payer, market: pool.address, baseVault: pool.base.vault, quoteVault: pool.quote.vault, userBase: wallet.base.recipient, userQuote: wallet.quote.recipient,
    positionId: input.positionId, rows: position.state.rows.map(row => ({id: row.id, shares: row.shares})), principalCredit: position.state.principalCredit,
    pages: pagesOfBins(position.bins).map(page => pageAddress(pool.address, page)), minimumBase: input.minBaseAtoms ?? 0n, minimumQuote: input.minQuoteAtoms ?? 0n,
    baseTokenProgram: pool.base.program, quoteTokenProgram: pool.quote.program, ...(tokenContext ? {tokenContext} : {}),
  }));
  const groups = core.transactions.map(instructions => instructions.filter(ix => !ix.programId.equals(ComputeBudgetProgram.programId)));
  groups[0] = [...wallet.before, ...groups[0]];
  groups[groups.length - 1] = [...groups[groups.length - 1], ...wallet.after];
  return buildPlan({
    ...input, action: 'exit', payer, slot: pool.slot, groups, separateGroups: true,
    rent: {paidLamports: wallet.rentLamports, pageLamports: 0n, refundedLamports: position.account.lamports + wallet.refundLamports, newPages: []},
    preview: {positionId: input.positionId, position: position.address, range: describeBins(pool, position.bins), value: valueOf(pool, position), positionRentLamports: position.account.lamports},
    warnings: wallet.warnings,
  });
}
