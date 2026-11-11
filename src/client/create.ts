/**
 * Creating a pool, optionally with its first position, in one transaction.
 *
 * Pool creation is permissionless. A pool's identity is its pair, bin step,
 * minimum fee and fee policy: none of them can be changed afterwards. The
 * starting price is the one thing that is not part of the identity, and it
 * matters: a pool opened away from the market price is arbitraged at once.
 */
import {SYSVAR_RENT_PUBKEY, type Connection, type PublicKey} from '@solana/web3.js';
import {MAGPI_IDL, marketAccountSize, movePageIds, planLaunch, preflightCreation, syncActiveBinInstruction, type Policy} from './core.js';
import {readAccounts, AccountNotFoundError} from './accounts.js';
import {canonicalPair, resolveAnchor} from './anchor.js';
import {pagesOfBins} from './directory.js';
import {resolveRange, targetsFor, walletTokens, type RangeInput, type ShapeInput} from './intent.js';
import {describeBins, type BinRange} from './liquidity.js';
import {buildPlan, warning, type BuildOptions, type Plan} from './plan.js';
import {loadPool, type Pool} from './pool.js';
import {binFromPrice, binPrice, type PriceInput} from './price.js';
import {associatedTokenAddress, mintDecimals, vaultAccountBytes, walletAccountBytes} from './tokens.js';
import {checkOptions, keysOf} from './options.js';

const U64_MAX = (1n << 64n) - 1n;

/** What `plan.createPool` takes: the pair, the bin step, the fee terms, the starting price and an optional first deposit. */
export type CreatePoolInput = {
  /** Creates and pays for the pool; owns the first position when `deposit` is given. Signs. */
  creator: PublicKey;
  /** The pair, in either order. The pool orders them itself (see `preview.baseMint`). */
  mintA: PublicKey;
  mintB: PublicKey;
  /** Width of one bin in basis points (1..500). */
  binStepBps: number;
  /** Lowest swap fee in parts per billion (1,000,000 = 0.1%). Fixed for the pool's life. */
  minFeeRatePpb: number;
  /** Fee policy. Fixed for the pool's life. */
  feePolicy: Policy;
  /** Starting price: `price` units of the other token per one `of`. Or give `initialActiveBinId`. */
  initialPrice?: {of: PublicKey; price: PriceInput};
  initialActiveBinId?: number;
  /**
   * Anchor Adaptive only. Omit when the pair's anchor is already admitted: it is
   * read from chain. The pair's first Anchor Adaptive pool admits the anchor
   * and must pass its eight accounts, revision 1 and the launch proofs.
   */
  anchor?: {accounts: PublicKey[]; revision: bigint; admissionProof?: PublicKey[]};
  /** A first position, opened and funded in the same transaction. */
  deposit?: {
    positionId?: bigint;
    /** `below`/`above` count from the starting bin. */
    range: RangeInput;
    shape?: ShapeInput;
    /**
     * Most atoms of the base and the quote token that may leave the wallet.
     * The pool's base is the mint that sorts lower by address bytes:
     * `canonicalPair(mintA, mintB)` returns `[base, quote]`.
     */
    maxBaseAtoms: bigint;
    maxQuoteAtoms: bigint;
    wrapSol?: boolean;
    unwrapSol?: boolean;
  };
  maxRentLamports?: bigint;
} & BuildOptions;

const CREATE_OPTIONS = keysOf<CreatePoolInput>()(['creator', 'mintA', 'mintB', 'binStepBps', 'minFeeRatePpb', 'feePolicy', 'initialPrice', 'initialActiveBinId', 'anchor', 'deposit', 'maxRentLamports', 'microLamports', 'recentBlockhash', 'computeUnitLimit']);
const CREATE_DEPOSIT_OPTIONS = keysOf<NonNullable<CreatePoolInput['deposit']>>()(['positionId', 'range', 'shape', 'maxBaseAtoms', 'maxQuoteAtoms', 'wrapSol', 'unwrapSol']);
const SYNC_OPTIONS = keysOf<SyncInput>()(['pool', 'payer', 'target', 'microLamports', 'recentBlockhash', 'computeUnitLimit']);

/** What `plan.createPool` previews: the new pool, its starting price and, with a deposit, the first position. */
export type CreatePoolPreview = {
  /** The new pool's address. */
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  initialActiveBinId: number;
  /** Starting price in human units, quote per base. */
  initialPrice: number;
  /** The first position's bins, when a deposit is included. */
  range: BinRange | null;
  positionId: bigint | null;
  /** Anchor Adaptive: the limits the anchor's own fee places on the pool's terms. */
  anchorLimits: unknown;
  /** True when this pool admits the pair's anchor (its first Anchor Adaptive pool). */
  admitsAnchor: boolean;
};

/**
 * Plan a new pool. The creation is validated against chain state first (mints,
 * badges, the anchor), and what it finds is returned as warnings.
 */
export async function planCreatePool(connection: Connection, input: CreatePoolInput): Promise<Plan<CreatePoolPreview>> {
  checkOptions(input, CREATE_OPTIONS, 'plan.createPool');
  if (input.initialPrice !== undefined) checkOptions(input.initialPrice, keysOf<NonNullable<CreatePoolInput['initialPrice']>>()(['of', 'price']), 'plan.createPool initialPrice');
  if (input.anchor !== undefined) checkOptions(input.anchor, keysOf<NonNullable<CreatePoolInput['anchor']>>()(['accounts', 'revision', 'admissionProof']), 'plan.createPool anchor');
  if (input.deposit !== undefined) checkOptions(input.deposit, CREATE_DEPOSIT_OPTIONS, 'plan.createPool deposit');
  const [baseMint, quoteMint] = canonicalPair(input.mintA, input.mintB);
  if (baseMint.equals(quoteMint)) throw new Error('A pool needs two different mints');
  const {slot, accounts: [baseAccount, quoteAccount, rentAccount]} = await readAccounts(connection, [baseMint, quoteMint, SYSVAR_RENT_PUBKEY]);
  if (!baseAccount) throw new AccountNotFoundError('Mint', baseMint);
  if (!quoteAccount) throw new AccountNotFoundError('Mint', quoteMint);
  const tokens = {
    base: {mint: baseMint, program: baseAccount.owner, decimals: mintDecimals(baseAccount), accountBytes: walletAccountBytes(baseAccount)},
    quote: {mint: quoteMint, program: quoteAccount.owner, decimals: mintDecimals(quoteAccount), accountBytes: walletAccountBytes(quoteAccount)},
  };
  const grid = {...tokens, state: {step: input.binStepBps}} as unknown as Pool;
  if ((input.initialPrice === undefined) === (input.initialActiveBinId === undefined)) throw new Error('Give exactly one of initialPrice and initialActiveBinId');
  let active: number;
  if (input.initialActiveBinId !== undefined) active = input.initialActiveBinId;
  else {
    const priced = input.initialPrice!.of;
    if (!priced.equals(baseMint) && !priced.equals(quoteMint)) throw new Error('initialPrice.of must be one of the two mints');
    active = binFromPrice(grid, input.initialPrice!.price, 'nearest', {inverse: priced.equals(quoteMint)});
  }

  let anchor = input.anchor;
  if (input.feePolicy.kind === 'anchorAdaptive' && !anchor) {
    const admitted = await resolveAnchor(connection, baseMint, quoteMint);
    if (!admitted) throw new Error('This pair has no admitted anchor yet. Its first Anchor Adaptive pool must pass `anchor`: the eight source accounts (anchor record first), revision 1 and the launch proofs.');
    anchor = {accounts: admitted.keys, revision: admitted.revision};
  }
  const budget = input.deposit ? {base: input.deposit.maxBaseAtoms, quote: input.deposit.maxQuoteAtoms} : null;
  // The preflight takes the amounts in the order the mints were given.
  const inGivenOrder = budget && (input.mintA.equals(baseMint) ? {grossA: budget.base, grossB: budget.quote} : {grossA: budget.quote, grossB: budget.base});
  const preflight = await preflightCreation(connection, {
    initialActiveBinId: active, payer: input.creator, mintA: input.mintA, mintB: input.mintB, binStepBps: input.binStepBps, minFeeRatePpb: input.minFeeRatePpb,
    feePolicy: input.feePolicy, ...(anchor ? {anchor} : {}), ...(inGivenOrder ? {initial: inGivenOrder} : {}),
  });
  if (!rentAccount) throw new AccountNotFoundError('Rent sysvar');
  const lamportsPerByteYear = rentAccount.data.readBigUInt64LE(0), threshold = rentAccount.data.readDoubleLE(8);
  const rentForBytes = (bytes: number) => BigInt(Math.floor(Number(BigInt(128 + bytes) * lamportsPerByteYear) * threshold));
  const poolRent = rentForBytes(marketAccountSize(input.feePolicy, input.minFeeRatePpb)) + rentForBytes(vaultAccountBytes(baseAccount)) + rentForBytes(vaultAccountBytes(quoteAccount));
  const warnings = preflight.warnings.map(w => warning(w.code, w.message));
  const previewBase = {
    pool: preflight.market, baseMint, quoteMint, initialActiveBinId: active, initialPrice: binPrice(grid, active),
    anchorLimits: preflight.anchorLimits ?? null, admitsAnchor: preflight.admitsAnchor,
  };

  if (!input.deposit || !budget) {
    return buildPlan({
      ...input, action: 'createPool', payer: input.creator, slot, groups: [[preflight.instruction]],
      rent: {paidLamports: poolRent, pageLamports: 0n, refundedLamports: 0n, newPages: []},
      preview: {...previewBase, range: null, positionId: null}, warnings,
    });
  }

  const positionId = input.deposit.positionId ?? 0n;
  const bins = resolveRange(input.deposit.range, {active, step: input.binStepBps}, tokens as unknown as Pool);
  const wallets = {base: associatedTokenAddress(input.creator, baseMint, tokens.base.program), quote: associatedTokenAddress(input.creator, quoteMint, tokens.quote.program)};
  const {accounts: [walletBase, walletQuote]} = await readAccounts(connection, [wallets.base, wallets.quote]);
  const fixedAccounts = MAGPI_IDL.instructions.find(i => i.name === 'initialize_pool')!.accounts.length;
  const launch = planLaunch({
    owner: input.creator, positionId, base: {mint: baseMint, recipient: wallets.base, program: tokens.base.program}, quote: {mint: quoteMint, recipient: wallets.quote, program: tokens.quote.program},
    baseMint, quoteMint, baseTokenProgram: tokens.base.program, quoteTokenProgram: tokens.quote.program, binStepBps: input.binStepBps, minFeeRatePpb: input.minFeeRatePpb,
    feePolicy: input.feePolicy, initialActiveBinId: active, targets: targetsFor(input.deposit.shape, bins, active), maxActiveBinSlippage: 0,
    maximumBase: budget.base, maximumQuote: budget.quote, poolRemainingAccounts: preflight.instruction.keys.slice(fixedAccounts),
    rentForBytes, maximumRentLamports: input.maxRentLamports ?? U64_MAX,
  });
  if (!launch.market.equals(preflight.market) || !launch.pool.data.equals(preflight.instruction.data)) throw new Error('The planned pool differs from the validated one; this is a bug in the SDK');
  const wallet = walletTokens({
    pool: {base: {...tokens.base, vault: launch.baseVault}, quote: {...tokens.quote, vault: launch.quoteVault}, rentForBytes},
    owner: input.creator, payer: input.creator, existing: {base: walletBase, quote: walletQuote}, spend: budget, wrapSol: input.deposit.wrapSol, unwrapSol: input.deposit.unwrapSol,
  });
  const newPages = pagesOfBins(bins);
  const rent = {paidLamports: poolRent + launch.open.rent.totalPaidLamports + wallet.rentLamports, pageLamports: launch.open.rent.pageLamports, refundedLamports: wallet.refundLamports, newPages};
  const describe = {...tokens, state: {step: input.binStepBps, active}} as unknown as Pool;
  return buildPlan({
    ...input, action: 'createPool', payer: input.creator, slot, groups: [[launch.pool], [...wallet.before, ...launch.open.instructions, ...wallet.after]], rent,
    preview: {...previewBase, range: describeBins(describe, bins, active), positionId},
    warnings: [...warnings, ...wallet.warnings, warning('newPages', `Creates bin page${newPages.length > 1 ? 's' : ''} ${newPages.join(', ')}: ${rent.pageLamports} lamports of page rent is never refunded.`)],
  });
}

// ------------------------------------------------------------------ sync

/** What `plan.syncActiveBin` takes: the pool and the bin to move its price to. */
export type SyncInput = {
  pool: PublicKey;
  /** Pays the fee. Anyone may sync a pool whose path is clear. */
  payer: PublicKey;
  /** The bin, or human price (quote per base, or base per quote with `inverse`), to move the active bin to. */
  target: {bin: number} | {price: PriceInput; inverse?: boolean};
} & BuildOptions;

/** What `plan.syncActiveBin` previews: the active bin and price before and after. */
export type SyncPreview = {activeBinBefore: number; activeBinAfter: number; priceBefore: number; priceAfter: number};

/**
 * Move a pool's active bin without a trade. It succeeds only when no liquidity
 * that a swap in that direction would fill sits on the path, so it cannot move
 * past anyone's quotes. A liquidity provider whose own range is in the way
 * uses `planRecentrePosition` with `syncPoolPrice` instead, which lifts the
 * range and moves the price in one instruction.
 */
export async function planSyncActiveBin(connection: Connection, input: SyncInput): Promise<Plan<SyncPreview>> {
  checkOptions(input, SYNC_OPTIONS, 'plan.syncActiveBin');
  checkOptions(input.target, input.target !== null && typeof input.target === 'object' && 'bin' in input.target ? ['bin'] : ['price', 'inverse'], 'plan.syncActiveBin target');
  const head = 'price' in input.target ? await loadPool(connection, input.pool, {pages: 'none'}) : null;
  const targetOf = (state: Pool['state']) => ('bin' in input.target ? input.target.bin : binFromPrice({base: head!.base, quote: head!.quote, state}, input.target.price, 'nearest', {inverse: input.target.inverse}));
  const pool = await loadPool(connection, input.pool, {
    ...(head ? {anchor: head.anchor} : {}),
    pages: (state, _funded, account) => movePageIds({sync: {targetActiveBinId: targetOf(state)}, market: account, expectedActiveBinId: state.active, maxActiveBinSlippage: 0, binStepBps: state.step, sources: [], targets: []}),
  });
  const target = targetOf(pool.state);
  if (target === pool.state.active) throw new Error(`The active bin is already ${target}`);
  const pages = [...pool.pages.keys()].sort((a, b) => a - b);
  const instruction = syncActiveBinInstruction({market: pool.address, step: pool.state.step, target, expectedActiveBinId: pool.state.active, pages});
  return buildPlan({
    ...input, action: 'syncActiveBin', payer: input.payer, slot: pool.slot, groups: [[instruction]],
    preview: {activeBinBefore: pool.state.active, activeBinAfter: target, priceBefore: binPrice(pool, pool.state.active), priceAfter: binPrice(pool, target)},
    warnings: [warning('noOfflinePreview', 'There is no offline preview for a sync: simulate before signing. It fails with Inventory when liquidity sits on the path.')],
  });
}
