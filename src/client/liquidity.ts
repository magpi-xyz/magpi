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
import {ALL, movePageIds, pageAddress, positionAddress, previewSelectedOwner, type MovePreviewRequest} from '../../core/src/market.js';
import type {PageSnapshot} from '../../core/src/exact-storage.js';
import {planOwnerExit} from '../../core/src/exit.js';
import {AtomicTransactionError} from '../../core/src/atomic-transaction.js';
import {decodePosition} from '../../core/src/state.js';
import {planDeposit as corePlanDeposit, planMove, planOpenPosition as corePlanOpenPosition, planPartialWithdraw, planSettleFees, type PreviewContext} from '../../core/src/rent-minimal.js';
import type {LpAsset} from '../../core/src/lp-lifecycle.js';
import {ComputeBudgetProgram} from '@solana/web3.js';
import type {Reader} from './accounts.js';
import {pagesOfBins} from './directory.js';
import {MAX_POSITION_BINS, requireRecordedDecimals, requireTokenContext, resolveRange, targetsFor, walletTokenAddresses, walletTokens, type RangeInput, type ShapeInput} from './intent.js';
import {buildPlan, warning, type BuildOptions, type Plan, type PlanWarning, type RentSummary} from './plan.js';
import {contextForPages, loadPool, type Pool, type PoolState} from './pool.js';
import {isAbsentAccount, loadPosition, type Position} from './position.js';
import {binFromPrice, binPrice, type PriceInput} from './price.js';
import {MagpiPlanError, planning} from './errors.js';
import {checkOptions, keysOf} from './options.js';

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

function storageWarnings(rent: RentSummary, sizingNote: string | null | undefined, unplaced: readonly number[] = []): PlanWarning[] {
  const warnings: PlanWarning[] = [];
  if (rent.newPages.length) warnings.push(warning('newPages', `Creates bin page${rent.newPages.length > 1 ? 's' : ''} ${rent.newPages.join(', ')}. Page rent (${rent.pageLamports} lamports in this plan) is never refunded; a range on existing pages avoids it.`));
  if (sizingNote) warnings.push(warning('sizingAssumption', sizingNote));
  if (unplaced.length) warnings.push(warning('unplacedBins', `Bins ${Math.min(...unplaced)}..${Math.max(...unplaced)} (${unplaced.length}) receive nothing at the current price with these amounts; no storage is paid for them.`));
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
/** The owner's token accounts as the program addresses them (existence is settled later, by `walletTokens`). */
const assetsOf = (pool: Pool, owner: PublicKey): {base: LpAsset; quote: LpAsset} => {
  const keys = walletTokenAddresses(pool, owner);
  return {base: {mint: pool.base.mint, vault: pool.base.vault, recipient: keys.base, program: pool.base.program}, quote: {mint: pool.quote.mint, vault: pool.quote.vault, recipient: keys.quote, program: pool.quote.program}};
};
function atoms(name: string, value: unknown): bigint {
  if (typeof value !== 'bigint' || value < 0n || value >= 1n << 64n) throw new Error(`${name} must be a bigint of token atoms from 0 up (use toAtoms to convert human units)`);
  return value;
}
function wholeBins(name: string, value: number | undefined): number {
  const n = value ?? 0;
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number of bins, 0 or more`);
  return n;
}
const requireDeposits = (pool: Pool, action: string) => { if (!pool.state.depositsEnabled) throw new MagpiPlanError('Paused', action); };
/** What a deposit takes from the wallet: the previewed debit when the active bin is pinned, else the caller's maximum. */
const depositSpend = (core: {preview: {walletBaseDelta: bigint; walletQuoteDelta: bigint} | null}, slippageBins: number, max: {base: bigint; quote: bigint}) => {
  const debit = (delta: bigint) => (delta > 0n ? delta : 0n);
  return core.preview && slippageBins === 0 ? {base: debit(core.preview.walletBaseDelta), quote: debit(core.preview.walletQuoteDelta)} : max;
};
/** Token decimals are needed before bins can be chosen from prices: one extra read, only for price ranges. */
const tokensFor = async (connection: Reader, pool: PublicKey, range: RangeInput | undefined) => (isPriceRange(range) ? loadPool(connection, pool, {pages: 'none'}) : null);


// The options each flow knows; anything else is refused (./options.ts).
const OPEN_OPTIONS = keysOf<OpenPositionInput>()(['pool', 'owner', 'payer', 'maxRentLamports', 'tokenContext', 'microLamports', 'recentBlockhash', 'computeUnitLimit', 'positionId', 'range', 'shape', 'maxBaseAtoms', 'maxQuoteAtoms', 'slippageBins', 'wrapSol', 'unwrapSol', 'allowEmptyPages']);
const DEPOSIT_OPTIONS = keysOf<DepositInput>()(['pool', 'owner', 'payer', 'maxRentLamports', 'tokenContext', 'microLamports', 'recentBlockhash', 'computeUnitLimit', 'positionId', 'range', 'shape', 'maxBaseAtoms', 'maxQuoteAtoms', 'slippageBins', 'wrapSol', 'unwrapSol', 'allowEmptyPages']);
const RECENTRE_OPTIONS = keysOf<RecentreInput>()(['pool', 'owner', 'payer', 'maxRentLamports', 'tokenContext', 'microLamports', 'recentBlockhash', 'computeUnitLimit', 'positionId', 'centre', 'range', 'keepRange', 'shape', 'syncPoolPrice', 'compoundFees', 'slippageBins', 'allowEmptyPages']);
const WITHDRAW_OPTIONS = keysOf<WithdrawInput>()(['pool', 'owner', 'payer', 'maxRentLamports', 'tokenContext', 'microLamports', 'recentBlockhash', 'computeUnitLimit', 'positionId', 'bins', 'percent', 'principalCredit', 'minBaseAtoms', 'minQuoteAtoms', 'unwrapSol']);
const SETTLE_OPTIONS = keysOf<SettleFeesInput>()(['pool', 'owner', 'payer', 'maxRentLamports', 'tokenContext', 'microLamports', 'recentBlockhash', 'computeUnitLimit', 'positionId', 'claim', 'compound', 'slippageBins', 'unwrapSol']);
const EXIT_OPTIONS = keysOf<ExitInput>()(['pool', 'owner', 'payer', 'maxRentLamports', 'tokenContext', 'microLamports', 'recentBlockhash', 'computeUnitLimit', 'positionId', 'minBaseAtoms', 'minQuoteAtoms', 'unwrapSol']);
/** A re-range centre: a bin, or a price. */
function checkCentre(centre: unknown): void {
  if (centre === undefined) return;
  checkOptions(centre, centre !== null && typeof centre === 'object' && 'bin' in centre ? ['bin'] : ['price', 'inverse'], 'plan.recentre centre');
}

// ------------------------------------------------------------------ open

/** What `plan.openPosition` takes: the pool, the owner, a range, a shape and the most of each token to deposit. */
export type OpenPositionInput = LiquidityCommon & {
  /** Default: the lowest position id (0..7) the owner does not use in this pool. */
  positionId?: bigint;
  range: RangeInput | {fundedBins: number | 'default'};
  /** Default `spot`. */
  shape?: ShapeInput;
  /** The most base and quote atoms that may leave the wallet. Bins above the active bin take base, bins below take quote. */
  maxBaseAtoms: bigint;
  maxQuoteAtoms: bigint;
  /** How many bins the active bin may have moved by when the transaction lands. Default 0: it must not have moved. */
  slippageBins?: number;
  /** Wrap native SOL for a wrapped-SOL side by exactly what the deposit takes beyond the account's balance. Default true. */
  wrapSol?: boolean;
  /** Close the wrapped-SOL account afterwards. Default: only when this plan had to create it. */
  unwrapSol?: boolean;
  /** Allow creating a page that receives no liquidity (pays rent for nothing). Default false. */
  allowEmptyPages?: boolean;
};

/** Opening a position previews the same things as a deposit. */
export type OpenPositionPreview = DepositPreview;

/** What a deposit previews: the bins, the amounts placed and the position's rows afterwards. */
export type DepositPreview = {
  positionId: bigint;
  position: PublicKey;
  /** The bins that receive liquidity. */
  range: BinRange | null;
  /** Atoms that leave the wallet. */
  deposit: {baseAtoms: bigint; quoteAtoms: bigint};
  /** Principal added by this plan per funded bin, in token atoms. */
  allocation: {bin: number; baseAtoms: bigint; quoteAtoms: bigint}[];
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
    allocation: rows.filter(row => row.shares > 0n).map(row => ({bin: row.id, baseAtoms: row.principalBase, quoteAtoms: row.principalQuote})),
    positionRows: core.rows.requiredRows, unplacedBins: core.previewUnplacedTargets,
  };
}

/** Resolve the opening width against the same state used to build the plan. */
export function openingBins(state: Pick<PoolState, 'policy' | 'active'>, base: bigint, quote: bigint, width: number | 'default'): number[] {
  const both = base > 0n && quote > 0n;
  if (base <= 0n && quote <= 0n) throw new Error('Supply at least one pool token');
  const anchor = state.policy.kind === 'anchorAdaptive';
  if (!anchor && state.policy.kind !== 'regimeAdaptive') throw new Error('Unknown pool fee mode');
  const count = width === 'default' ? (anchor ? (both ? 10 : 5) : (both ? 69 : 34)) : width;
  if (!Number.isSafeInteger(count) || count < (both ? 2 : 1) || count > MAX_POSITION_BINS) throw new Error('Invalid funded bin count');
  // An odd two-sided Regime range includes the active bin. Anchor treats it as a marker.
  const centre = both && !anchor && count % 2 === 1;
  const below = both ? Math.floor(count / 2) : quote > 0n ? count : 0;
  return Array.from({length: count}, (_, i) => state.active + i - below + (i >= below && !centre ? 1 : 0));
}

/**
 * Open a position and fund it, in one transaction: token accounts if missing,
 * wrapped SOL if needed, exactly the page slots and position rows the deposit
 * fills, then the deposit.
 */
export async function planOpenPosition(connection: Reader, input: OpenPositionInput): Promise<Plan<OpenPositionPreview>> {
  checkOptions(input, OPEN_OPTIONS, 'plan.openPosition');
  const payer = input.payer ?? input.owner;
  const range = input.range;
  const tokens = range && 'fundedBins' in range ? null : await tokensFor(connection, input.pool, range);
  const binsFor = (state: PoolState, priceTokens = tokens) => {
    if (!range || !('fundedBins' in range)) return resolveRange(range, state, priceTokens ?? undefined);
    checkOptions(range, ['fundedBins'], 'opening range');
    return openingBins(state, input.maxBaseAtoms, input.maxQuoteAtoms, range.fundedBins);
  };
  const candidates = input.positionId === undefined ? Array.from({length: 8}, (_, i) => BigInt(i)) : [input.positionId];
  const pool = await loadPool(connection, input.pool, {
    ...(tokens ? {anchor: tokens.anchor} : {}),
    pages: state => pagesOfBins(binsFor(state)),
    extra: state => [...walletKeys(state, input.owner), ...candidates.map(id => positionAddress(input.pool, input.owner, id))],
  });
  const at = (id: bigint) => pool.extras.get(positionAddress(input.pool, input.owner, id).toBase58()) ?? null;
  const positionId = candidates.find(id => isAbsentAccount(at(id)));
  if (positionId === undefined) throw new Error(input.positionId === undefined ? 'Position ids 0..7 are all in use in this pool; pass a positionId' : `Position ${input.positionId} already exists in this pool; use deposit to add to it`);
  const bins = binsFor(pool.state, pool);
  const max = {base: atoms('maxBaseAtoms', input.maxBaseAtoms), quote: atoms('maxQuoteAtoms', input.maxQuoteAtoms)}, slippageBins = wholeBins('slippageBins', input.slippageBins);
  requireDeposits(pool, 'Opening the position');
  const assets = assetsOf(pool, input.owner);
  const tokenContext = await requireTokenContext(connection, pool, input.tokenContext, 'Opening the position');
  const core = planning('Opening the position', () => corePlanOpenPosition({
    owner: input.owner, payer, market: pool.context.market, positionId, base: assets.base, quote: assets.quote, tokenContext,
    targets: targetsFor(input.shape, bins, pool.state.active), expectedActiveBinId: pool.state.active, maxActiveBinSlippage: slippageBins,
    maximumBase: max.base, maximumQuote: max.quote, pages: pageSnapshots(pool, pagesOfBins(bins)),
    rentForBytes: pool.rentForBytes, maximumRentLamports: input.maxRentLamports ?? U64_MAX, snapshot: previewContext(pool),
    existingPosition: at(positionId), allowEmptyPages: input.allowEmptyPages,
  }));
  const wallet = walletTokens({pool, owner: input.owner, payer, existing: walletAccounts(pool, input.owner), spend: depositSpend(core, slippageBins, max), wrapSol: input.wrapSol, unwrapSol: input.unwrapSol});
  const rent = rentSummary(core.rent, core.pages, wallet);
  return buildPlan({
    ...input, action: 'openPosition', payer, slot: pool.slot, groups: [[...wallet.before, ...core.instructions, ...wallet.after]], rent,
    preview: depositPreview(pool, input.owner, positionId, core),
    warnings: [...wallet.warnings, ...storageWarnings(rent, core.sizingNote, core.previewUnplacedTargets)],
  });
}

// ------------------------------------------------------------------ deposit

/** What `plan.deposit` takes: a position and the most of each token to add. */
export type DepositInput = LiquidityCommon & {
  positionId: bigint;
  /** Default: the bins the position already holds (no new storage). */
  range?: RangeInput;
  shape?: ShapeInput;
  maxBaseAtoms: bigint;
  maxQuoteAtoms: bigint;
  slippageBins?: number;
  wrapSol?: boolean;
  unwrapSol?: boolean;
  allowEmptyPages?: boolean;
};

/** Add liquidity to an existing position in one transaction, growing storage only for bins it does not hold yet. */
export async function planDeposit(connection: Reader, input: DepositInput): Promise<Plan<DepositPreview>> {
  checkOptions(input, DEPOSIT_OPTIONS, 'plan.deposit');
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
  const max = {base: atoms('maxBaseAtoms', input.maxBaseAtoms), quote: atoms('maxQuoteAtoms', input.maxQuoteAtoms)}, slippageBins = wholeBins('slippageBins', input.slippageBins);
  requireDeposits(pool, 'The deposit');
  const assets = assetsOf(pool, input.owner);
  const tokenContext = await requireTokenContext(connection, pool, input.tokenContext, 'The deposit');
  const core = planning('The deposit', () => corePlanDeposit({
    owner: input.owner, payer, market: pool.context.market, positionId: input.positionId, position: position.account, base: assets.base, quote: assets.quote,
    tokenContext, targets: targetsFor(input.shape, bins, pool.state.active),
    expectedActiveBinId: pool.state.active, maxActiveBinSlippage: slippageBins, maximumBase: max.base, maximumQuote: max.quote,
    pages: pageSnapshots(pool, pagesOfBins(bins)), rentForBytes: pool.rentForBytes, maximumRentLamports: input.maxRentLamports ?? U64_MAX,
    snapshot: previewContext(pool), allowEmptyPages: input.allowEmptyPages,
  }));
  const wallet = walletTokens({pool, owner: input.owner, payer, existing: walletAccounts(pool, input.owner), spend: depositSpend(core, slippageBins, max), wrapSol: input.wrapSol, unwrapSol: input.unwrapSol});
  const rent = rentSummary(core.rent, core.pages, wallet);
  return buildPlan({
    ...input, action: 'deposit', payer, slot: pool.slot, groups: [[...wallet.before, ...core.instructions, ...wallet.after]], rent,
    preview: depositPreview(pool, input.owner, input.positionId, core),
    warnings: [...wallet.warnings, ...storageWarnings(rent, core.sizingNote, core.previewUnplacedTargets)],
  });
}

// ------------------------------------------------------------------ recentre

/** What `plan.recentre` takes: a position and, optionally, a new range, shape or centre. One move, no tokens leave the position. */
export type RecentreInput = LiquidityCommon & {
  positionId: bigint;
  /** Redistribute over exactly the currently held bin ids, including gaps. */
  keepRange?: boolean;
  /** Where the range is centred. Default: the pool's active bin. */
  centre?: {bin: number} | {price: PriceInput; inverse?: boolean};
  /** The new bins. `below`/`above` are counted from the centre. Default: as many bins as the position holds now, split evenly around the centre. */
  range?: RangeInput;
  /** Default `spot`. */
  shape?: ShapeInput;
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

/** What a re-range previews: the range before and after, what moved and what stays as credit. */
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
  checkOptions(input, RECENTRE_OPTIONS, 'plan.recentre'); checkCentre(input.centre);
  if (input.keepRange && (input.range || input.centre || input.syncPoolPrice)) throw new Error('keepRange cannot move the range or sync the price');
  const payer = input.payer ?? input.owner;
  const needTokens = isPriceRange(input.range) || (input.centre !== undefined && 'price' in input.centre);
  const tokens = needTokens ? await loadPool(connection, input.pool, {pages: 'none'}) : null;
  const slippageBins = wholeBins('slippageBins', input.slippageBins);
  if (input.syncPoolPrice && input.centre === undefined) throw new Error('syncPoolPrice moves the pool price to `centre`: give the centre bin or price');
  type Loaded = {rows: {id: number}[]; principalCredit: {base: bigint; quote: bigint}} | null;
  const design = (state: PoolState, loaded: Loaded): MovePreviewRequest & {centre: number} => {
    const held = (loaded?.rows ?? []).map(row => row.id), credit = loaded?.principalCredit ?? {base: 0n, quote: 0n};
    const centre = input.centre === undefined ? state.active : 'bin' in input.centre ? input.centre.bin
      : binFromPrice({base: tokens!.base, quote: tokens!.quote, state}, input.centre.price, 'nearest', {inverse: input.centre.inverse});
    if (!input.range && held.length === 0) throw new Error('The position holds no bins: give a range to place its principal credit in');
    const below = Math.floor((held.length - 1) / 2);
    const targetIds = input.keepRange ? held : input.range ? resolveRange(input.range, {active: centre, step: state.step}, tokens ?? undefined) : resolveRange({below, above: held.length - 1 - below, centre}, state);
    const sync = input.syncPoolPrice && centre !== state.active ? {targetActiveBinId: centre} : undefined;
    return {
      centre, ...(sync ? {sync} : {}), positionId: input.positionId, expectedActiveBinId: state.active, maxActiveBinSlippage: sync ? 0 : slippageBins,
      sources: held.map(id => ({id, fractionPpm: 1_000_000})), targets: targetsFor(input.shape, targetIds, sync?.targetActiveBinId ?? state.active),
      // Principal parked in the position by an earlier move goes back into bins with the rest.
      ...(credit.base > 0n ? {principalCreditBase: ALL} : {}), ...(credit.quote > 0n ? {principalCreditQuote: ALL} : {}),
      compoundFees: input.compoundFees ?? false, minBaseRedeployed: 0n, minQuoteRedeployed: 0n,
    };
  };
  const envelopeOf = (request: MovePreviewRequest, market: Pool['context']['market'], step: number) => movePageIds({...request, market, binStepBps: step});
  const {pool, position} = await loadPosition(connection, input, {
    pages: (state, loaded, _funded, poolAccount) => {
      if (!loaded || (loaded.rows.length === 0 && loaded.principalCredit.base + loaded.principalCredit.quote === 0n)) return [];
      return envelopeOf(design(state, loaded), poolAccount, state.step);
    },
  });
  if (!position) throw new Error(`Position ${input.positionId} does not exist in this pool`);
  const credit = position.state.principalCredit;
  if (position.bins.length === 0 && credit.base + credit.quote === 0n) throw new Error('The position holds no liquidity to move; deposit instead');
  // A move transfers no token, but it cannot be previewed on a pool whose mint changed decimals.
  requireRecordedDecimals(pool, 'The move');
  const {centre, ...request} = design(pool.state, position.state);
  const targets = request.targets.map(target => target.id), sync = request.sync;
  const envelope = envelopeOf(request, pool.context.market, pool.state.step);
  let core: ReturnType<typeof planMove>;
  try {
    core = planning('The move', () => planMove({
      owner: input.owner, payer, market: pool.context.market, position: position.account, request,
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
  const parked = preview.baseParked + preview.quoteParked > 0n;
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
      ...(binsAfter.length < targets.length ? [warning('partialPlacement', `Only ${binsAfter.length} of the ${targets.length} requested bins receive liquidity: the position holds nothing to place on the other side of the price (bins above the active bin take base, bins below take quote). Without a range, the next move keeps ${binsAfter.length} bins.`)] : []),
      ...(sync ? [warning('movesPoolPrice', `This also moves the pool's price: its active bin goes from ${pool.state.active} to ${centre}. Every quote in the pool is re-priced.`)] : []),
      ...(input.centre === undefined && position.bins.length > 0 && (pool.state.active < Math.min(...position.bins) || pool.state.active > Math.max(...position.bins))
        ? [warning('activeOutsideRange', "The pool's active bin is outside this position's range, and an active bin that sits in empty bins can be moved by anyone without a trade. Check the pool's price against the market before signing, or pass `centre`.")] : []),
      ...(parked ? [warning('parkedCredit', 'Part of the position could not be placed in the new range and stays in the position as principal credit. The next recentre places it again; withdraw or exit pays it out.')] : []),
    ],
  });
}

// ------------------------------------------------------------------ withdraw

/** What `plan.withdraw` takes: a position, a share of its bins and optional minimum amounts. */
export type WithdrawInput = LiquidityCommon & {
  positionId: bigint;
  /** Default: every bin the position holds. */
  bins?: readonly number[];
  /** Share of each selected bin to withdraw, in percent (0 < percent <= 100, up to 4 decimals). Default 100. */
  percent?: number;
  /** Also pay out the position's principal credit (principal a move parked outside bins). Default: true when every bin is withdrawn in full, else false. */
  principalCredit?: boolean;
  /** Fail unless at least this much reaches the wallet. Default 0. */
  minBaseAtoms?: bigint;
  minQuoteAtoms?: bigint;
  /** Close the wrapped-SOL account afterwards so the owner holds native SOL. Default: only when this plan had to create that account. */
  unwrapSol?: boolean;
};

/** What a position holds: principal (bins plus credit) and unclaimed fees, in token atoms. */
export type PositionValue = {
  /** Liquidity in bins plus principal credit. */
  principal: {baseAtoms: bigint; quoteAtoms: bigint};
  /** Earned swap fees not yet claimed. */
  fees: {baseAtoms: bigint; quoteAtoms: bigint};
};

/** What a withdrawal previews: the bins and shares removed and the rows left. */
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

export function valueOf(pool: Pool, position: Position): PositionValue {
  requireRecordedDecimals(pool, 'Valuing the position');
  // With no bins there is nothing to preview: the position is its two credit balances.
  if (position.bins.length === 0) return {
    principal: {baseAtoms: position.state.principalCredit.base, quoteAtoms: position.state.principalCredit.quote},
    fees: {baseAtoms: position.state.feeCredit.base, quoteAtoms: position.state.feeCredit.quote},
  };
  const v = planning('Valuing the position', () => previewSelectedOwner(contextForPages(pool, pagesOfBins(position.bins)), position.owner, [{id: position.positionId, account: position.account}]));
  return {principal: {baseAtoms: v.principalBase, quoteAtoms: v.principalQuote}, fees: {baseAtoms: v.feeBaseWhole, quoteAtoms: v.feeQuoteWhole}};
}

/**
 * Withdraw part of a position in one transaction and shrink the position to the
 * rows that remain, which refunds their rent. To withdraw everything, claim the
 * fees and reclaim the whole position rent, use `planExitPosition`.
 */
export async function planWithdraw(connection: Reader, input: WithdrawInput): Promise<Plan<WithdrawPreview>> {
  checkOptions(input, WITHDRAW_OPTIONS, 'plan.withdraw');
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
  const everything = rows.length === position.bins.length && ppm === 1_000_000;
  const credit = position.state.principalCredit, hasCredit = credit.base + credit.quote > 0n;
  const drawCredit = (input.principalCredit ?? everything) && hasCredit;
  if (rows.length === 0 && !drawCredit) throw new Error(position.bins.length === 0 ? 'The position holds no liquidity to withdraw; use exit to claim its fees and close it' : 'Nothing to withdraw: the selected share of every bin rounds to zero');
  const wallet = walletTokens({pool, owner: input.owner, payer, existing: walletAccounts(pool, input.owner), spend: {base: 0n, quote: 0n}, unwrapSol: input.unwrapSol});
  const tokenContext = await requireTokenContext(connection, pool, input.tokenContext, 'The withdrawal');
  const core = planning('The withdrawal', () => planPartialWithdraw({
    owner: input.owner, market: pool.address, positionId: input.positionId, base: wallet.base, quote: wallet.quote, tokenContext,
    pages: pagesOfBins(rows.map(row => row.id)).map(page => pageAddress(pool.address, page)), rows, ...(drawCredit ? {principalCreditBase: ALL, principalCreditQuote: ALL} : {}),
    minimumNetBase: atoms('minBaseAtoms', input.minBaseAtoms ?? 0n), minimumNetQuote: atoms('minQuoteAtoms', input.minQuoteAtoms ?? 0n), position: position.account, rentForBytes: pool.rentForBytes,
  }));
  const pageCount = pagesOfBins(rows.map(row => row.id)).length;
  const build = () => buildPlan({
    ...input, action: 'withdraw', payer, slot: pool.slot, groups: [[...wallet.before, ...core.instructions, ...wallet.after]],
    rent: rentSummary(core.rent, null, wallet),
    preview: {
      positionId: input.positionId, position: position.address, range: describeBins(pool, rows.map(row => row.id)),
      rows: rows.map(row => ({bin: row.id, shares: row.shares, allShares: row.shares === held.get(row.id)})),
      positionBefore: valueOf(pool, position), positionRowsAfter: core.rows.requiredRows,
    },
    warnings: [
      ...wallet.warnings,
      ...(everything ? [warning('withdrawsAll', 'This withdraws all liquidity but leaves the position open with its earned fees. Use exit to claim the fees and reclaim the position rent in the same transaction.')] : []),
      ...(hasCredit && !drawCredit ? [warning('creditLeft', `The position also holds principal credit (${credit.base} base, ${credit.quote} quote atoms) outside its bins; it stays in the position. Pass principalCredit: true to pay it out.`)] : []),
      ...(rows.length > 64 ? [warning('largeRemoval', `This removes ${rows.length} bins in one instruction, more than the 64 the exit planner stages at a time; simulate it, and withdraw in parts if it runs out of compute.`)] : []),
    ],
  });
  try { return build(); }
  catch (error) {
    if (!(error instanceof AtomicTransactionError) || pageCount <= 8) throw error;
    throw new Error(`The selected bins sit on ${pageCount} pages, more than one transaction can name. Pass \`bins\` to withdraw a few pages at a time.`, {cause: error});
  }
}

// ------------------------------------------------------------------ fees

/** What `plan.settleFees` takes: a position, and whether to claim fees, compound them, or both. */
export type SettleFeesInput = LiquidityCommon & {
  positionId: bigint;
  /** Pay earned fees to the wallet: both tokens (true), one token, or none (false). Default true. */
  claim?: boolean | 'base' | 'quote';
  /** First reinvest earned fees into the bins the position holds; the claim then pays only what was not reinvested. Default false. */
  compound?: boolean;
  slippageBins?: number;
  unwrapSol?: boolean;
};

/** What a fee settlement previews: the fees before and the order of the instructions. */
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
  checkOptions(input, SETTLE_OPTIONS, 'plan.settleFees');
  const payer = input.payer ?? input.owner;
  const claim = input.claim ?? true, compound = input.compound ?? false;
  if (!claim && !compound) throw new Error('Nothing to do: set claim and/or compound');
  const {pool, position} = await loadPosition(connection, input, {extra: state => walletKeys(state, input.owner)});
  if (!position) throw new Error(`Position ${input.positionId} does not exist in this pool`);
  if (compound && position.bins.length === 0) throw new Error('The position holds no bins to compound into');
  const tokenContext = await requireTokenContext(connection, pool, input.tokenContext, 'Settling fees');
  // Settling nothing still costs a transaction fee: say so (a fee can still accrue before it lands).
  const fees = valueOf(pool, position).fees;
  const claimable = claim === 'base' ? fees.baseAtoms : claim === 'quote' ? fees.quoteAtoms : fees.baseAtoms + fees.quoteAtoms;
  const nothing = (compound ? fees.baseAtoms + fees.quoteAtoms : claimable) === 0n
    ? [warning('nothingToSettle', `The position has earned no fee${claim === 'base' || claim === 'quote' ? ` in its ${claim} token` : ''} at this snapshot: sending this pays a transaction fee and settles nothing.`)] : [];
  const wallet = walletTokens({pool, owner: input.owner, payer, existing: walletAccounts(pool, input.owner), spend: {base: 0n, quote: 0n}, unwrapSol: input.unwrapSol, ...(claim === 'base' || claim === 'quote' ? {only: claim} : {})});
  const core = planning('Settling fees', () => planSettleFees({
    owner: input.owner, payer, market: pool.context.market, positionId: input.positionId, position: position.account, base: wallet.base, quote: wallet.quote,
    tokenContext, pages: pageSnapshots(pool, pagesOfBins(position.bins)),
    rentForBytes: pool.rentForBytes, maximumRentLamports: input.maxRentLamports ?? U64_MAX,
    ...(compound ? {compound: {sourceBinIds: position.bins, targets: position.bins.map(id => ({id, weight: 1})), expectedActiveBinId: pool.state.active, maxActiveBinSlippage: input.slippageBins ?? 0}} : {}),
    ...(claim ? {claim: {ids: 'held' as const, ...(claim === true ? {} : {side: claim})}} : {}),
  }));
  const before = claim ? wallet.before : [], after = claim ? wallet.after : [];
  return buildPlan({
    ...input, action: 'settleFees', payer, slot: pool.slot, groups: [[...before, ...core.instructions, ...after]],
    rent: rentSummary(core.rent, core.compound?.pages, claim ? wallet : undefined),
    preview: {positionId: input.positionId, position: position.address, range: describeBins(pool, position.bins), feesBefore: fees, order: core.order},
    warnings: [...(claim ? wallet.warnings : []), ...nothing],
  });
}

// ------------------------------------------------------------------ exit

/** What `plan.exit` takes: a position and optional minimum amounts. */
export type ExitInput = LiquidityCommon & {
  positionId: bigint;
  /** Fail unless at least this much principal reaches the wallet. Default 0. */
  minBaseAtoms?: bigint;
  minQuoteAtoms?: bigint;
  unwrapSol?: boolean;
};

/** What an exit previews: everything the position holds and the rent returned. */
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
 * for most positions; one of several hundred bins is staged over several
 * transactions, in order.
 */
export async function planExitPosition(connection: Reader, input: ExitInput): Promise<Plan<ExitPreview>> {
  checkOptions(input, EXIT_OPTIONS, 'plan.exit');
  const payer = input.payer ?? input.owner;
  const {pool, position} = await loadPosition(connection, input, {extra: state => walletKeys(state, input.owner)});
  if (!position) throw new Error(`Position ${input.positionId} does not exist in this pool`);
  const wallet = walletTokens({pool, owner: input.owner, payer, existing: walletAccounts(pool, input.owner), spend: {base: 0n, quote: 0n}, unwrapSol: input.unwrapSol});
  const tokenContext = await requireTokenContext(connection, pool, input.tokenContext, 'The exit');
  const minBase = atoms('minBaseAtoms', input.minBaseAtoms ?? 0n), minQuote = atoms('minQuoteAtoms', input.minQuoteAtoms ?? 0n);
  if (minBase + minQuote > 0n && position.bins.length > 64) throw new Error('minBaseAtoms and minQuoteAtoms apply to one withdrawal step; this position has more than 64 bins and is withdrawn in several steps. Omit the minimums and check the simulation, or withdraw in parts first.');
  const tooManyPages = (cause: unknown) => new Error(`This position's bins sit on ${pagesOfBins(position.bins).length} pages, more than one transaction can name. Withdraw some of the bins first (plan.withdraw with \`bins\`, a few pages at a time), then exit.`, {cause});
  const exitPlan = () => planOwnerExit({
    owner: input.owner, feePayer: payer, market: pool.address, baseVault: pool.base.vault, quoteVault: pool.quote.vault, userBase: wallet.base.recipient, userQuote: wallet.quote.recipient,
    positionId: input.positionId, rows: position.state.rows.map(row => ({id: row.id, shares: row.shares})), principalCredit: position.state.principalCredit,
    pages: pagesOfBins(position.bins).map(page => pageAddress(pool.address, page)), minimumBase: minBase, minimumQuote: minQuote,
    baseTokenProgram: pool.base.program, quoteTokenProgram: pool.quote.program, ...(tokenContext ? {tokenContext} : {}),
  });
  const core = planning('The exit', () => {
    try { return exitPlan(); }
    catch (error) { throw error instanceof Error && /versioned transport/.test(error.message) ? tooManyPages(error) : error; }
  });
  const groups = core.transactions.map(instructions => instructions.filter(ix => !ix.programId.equals(ComputeBudgetProgram.programId)));
  const build = (list: typeof groups) => buildPlan({
    ...input, action: 'exit', payer, slot: pool.slot, groups: list, separateGroups: true,
    rent: {paidLamports: wallet.rentLamports, pageLamports: 0n, refundedLamports: position.account.lamports + wallet.refundLamports, newPages: []},
    preview: {positionId: input.positionId, position: position.address, range: describeBins(pool, position.bins), value: valueOf(pool, position), positionRentLamports: position.account.lamports},
    warnings: wallet.warnings,
  });
  // Token-account setup and cleanup ride with the first and last step when they fit; a step
  // already filled to the packet gets them as steps of their own instead.
  try { return build(groups.map((group, i) => [...(i === 0 ? wallet.before : []), ...group, ...(i === groups.length - 1 ? wallet.after : [])])); }
  catch (error) {
    if (!(error instanceof AtomicTransactionError)) throw error;
    return build([wallet.before, ...groups, wallet.after]);
  }
}
