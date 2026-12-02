/**
 * Turning what a caller means (a price range, a shape, "use my wallet") into
 * what the program takes (bin ids, weights, token accounts).
 */
import type {AccountMeta, PublicKey, TransactionInstruction} from '@solana/web3.js';
import {TOKEN_PROGRAM} from '../../core/src/index.js';
import {inspectHookMetadata, inspectMintAdmission, type TargetBin} from '../../core/src/market.js';
import {hookMetadataAddress} from '../../core/src/token-hooks.js';
import {bidAsk, curve, shapeWeights, spot, type LiquidityShape} from '../shapes/index.js';
import type {LpAsset} from '../../core/src/lp-lifecycle.js';
import {readAccounts, type ChainAccount, type Reader} from './accounts.js';
import type {Pool, PoolState} from './pool.js';
import {binFromPrice, type PriceInput} from './price.js';
import {warning, type PlanWarning} from './plan.js';
import {WRAPPED_SOL_MINT, associatedTokenAddress, createAssociatedTokenAccountIdempotent, tokenBalance, unwrapSol, wrapSol, TOKEN_ACCOUNT_BYTES} from './tokens.js';
import {checkOptions} from './options.js';
import {MAX_HOOK_EXTRAS, MagpiPlanError} from './errors.js';

/** Which bins a position covers. Bin ranges are inclusive. */
export type RangeInput =
  /** These bin ids exactly. */
  | {bins: readonly number[]}
  /** Every bin from `lowerBin` to `upperBin`. */
  | {lowerBin: number; upperBin: number}
  /** `below` bins under and `above` bins over a centre bin (the pool's active bin unless `centre` is given), centre included. */
  | {below: number; above: number; centre?: number}
  /** Every bin whose price lies inside the human price range (quote per base, or base per quote with `inverse`). Rounds inward. */
  | {lowerPrice: PriceInput; upperPrice: PriceInput; inverse?: boolean};

/** Largest position the program supports. */
export const MAX_POSITION_BINS = 2048;

/** Resolve a range to ascending bin ids. Price ranges need the pool's token decimals. */
export function resolveRange(range: RangeInput, state: Pick<PoolState, 'active' | 'step'>, tokens?: Pick<Pool, 'base' | 'quote'>): number[] {
  if (range === null || typeof range !== 'object') throw new TypeError('range must be an object: {bins}, {lowerBin, upperBin}, {below, above, centre?} or {lowerPrice, upperPrice, inverse?}');
  const form = 'bins' in range ? ['bins'] : 'lowerBin' in range || 'upperBin' in range ? ['lowerBin', 'upperBin']
    : 'below' in range || 'above' in range ? ['below', 'above', 'centre'] : 'lowerPrice' in range || 'upperPrice' in range ? ['lowerPrice', 'upperPrice', 'inverse'] : null;
  if (!form) throw new TypeError('range must be {bins}, {lowerBin, upperBin}, {below, above, centre?} or {lowerPrice, upperPrice, inverse?}');
  checkOptions(range, form, 'range');
  let bins: number[];
  if ('bins' in range) bins = [...range.bins];
  else if ('lowerBin' in range) bins = span(range.lowerBin, range.upperBin);
  else if ('below' in range) {
    if (!Number.isInteger(range.below) || !Number.isInteger(range.above) || range.below < 0 || range.above < 0) throw new Error('Range `below` and `above` must be whole numbers of bins');
    const centre = range.centre ?? state.active;
    bins = span(centre - range.below, centre + range.above);
  } else {
    if (!tokens) throw new Error('A price range needs the pool token decimals');
    const pool = {...tokens, state: state as PoolState};
    // Round inward in the orientation given: the lower price up, the upper price down.
    const a = binFromPrice(pool, range.lowerPrice, 'ceil', {inverse: range.inverse});
    const b = binFromPrice(pool, range.upperPrice, 'floor', {inverse: range.inverse});
    const [lower, upper] = range.inverse ? [b, a] : [a, b];
    if (lower > upper) throw new Error('The price range holds no bin: check that lowerPrice is below upperPrice and that they are at least one bin apart');
    bins = span(lower, upper);
  }
  bins = [...new Set(bins)].sort((x, y) => x - y);
  if (bins.length === 0) throw new Error('The range holds no bin');
  if (bins.length > MAX_POSITION_BINS) throw new Error(`The range holds ${bins.length} bins; a position holds at most ${MAX_POSITION_BINS}`);
  for (const id of bins) if (!Number.isInteger(id)) throw new Error(`Invalid bin id ${id}`);
  return bins;
}

function span(lower: number, upper: number): number[] {
  if (!Number.isInteger(lower) || !Number.isInteger(upper) || lower > upper) throw new Error(`Invalid bin range ${lower}..${upper}`);
  if (upper - lower + 1 > MAX_POSITION_BINS) throw new Error(`The range holds ${upper - lower + 1} bins; a position holds at most ${MAX_POSITION_BINS}`);
  return Array.from({length: upper - lower + 1}, (_, i) => lower + i);
}

/** The built-in shapes by name. See `shapes` for what each does. */
export type Shape = 'spot' | 'curve' | 'bidAsk';

/**
 * How a flow spreads liquidity over its bins: a built-in shape by name, any
 * `LiquidityShape` (built-in or your own), or one weight per bin.
 */
export type ShapeInput = Shape | LiquidityShape | readonly TargetBin[];

const BY_NAME: Record<Shape, LiquidityShape> = {spot, curve, bidAsk};

/** Weights for `bins` around `centre`. Default `spot`. */
export function targetsFor(shape: ShapeInput | undefined, bins: readonly number[], centre: number): TargetBin[] {
  if (shape === undefined) return shapeWeights(spot, bins, centre);
  if (typeof shape === 'string') {
    const named = BY_NAME[shape as Shape];
    if (!named) throw new Error(`Unknown shape ${String(shape)}; use spot, curve, bidAsk, a LiquidityShape or a list of {id, weight}`);
    return shapeWeights(named, bins, centre);
  }
  if (Array.isArray(shape)) {
    const ids = (shape as TargetBin[]).map(t => t.id).sort((a, b) => a - b);
    if (ids.length !== bins.length || ids.some((id, i) => id !== bins[i])) throw new Error('Custom weights must name exactly the bins of the range');
    return shapeWeights({name: 'custom weights', description: '', weights: () => shape as TargetBin[]}, bins, centre);
  }
  if (typeof (shape as LiquidityShape).weights === 'function') return shapeWeights(shape as LiquidityShape, bins, centre);
  throw new Error('shape must be spot, curve, bidAsk, a LiquidityShape or a list of {id, weight}');
}

const isClassic = (pool: Pool) => pool.base.program.equals(TOKEN_PROGRAM) && pool.quote.program.equals(TOKEN_PROGRAM);

/**
 * Refuse a pool whose Token-2022 mint no longer has the decimals the pool
 * recorded when it was created. Bin prices are in the recorded atoms, so the
 * program refuses to transfer such a token and nothing is previewed on the
 * pool. A pair of classic mints is not checked, as in the program: a classic
 * mint cannot be closed and created again.
 */
export function requireRecordedDecimals(pool: Pool, action: string): void {
  if (!isClassic(pool) && (pool.base.decimals !== pool.state.baseDecimals || pool.quote.decimals !== pool.state.quoteDecimals)) throw new MagpiPlanError('MintDecimals', action);
}

/**
 * Refuse more transfer-hook extra accounts than the program resolves in one
 * instruction (`MAX_HOOK_EXTRAS`, counted across both tokens).
 *
 * `sections` is what the caller resolved, base token first: for each token
 * with an active hook that moves, the hook program, its metadata account,
 * then its extra accounts. The program finds a section by those first two
 * addresses, and so does this count.
 */
export async function requireHookExtras(connection: Reader, pool: Pool, sections: readonly AccountMeta[], action: string): Promise<void> {
  const {tokenMints, clock} = pool.context;
  if (!tokenMints || !clock || sections.length <= MAX_HOOK_EXTRAS) return;
  const epoch = clock.data.readBigUInt64LE(16);
  const heads = tokenMints.map(mint => {
    const hook = inspectMintAdmission(mint, epoch).hookProgram;
    return hook && {hook, metadata: hookMetadataAddress(mint.key, hook)};
  });
  const startsAt = (side: number, offset: number) => {
    const head = heads[side];
    return head && sections[offset]?.pubkey.equals(head.hook) && sections[offset + 1]?.pubkey.equals(head.metadata);
  };
  let extras = sections.length;
  if (startsAt(0, 0)) {
    extras -= 2;
    // Read the base list only when a second section would change the verdict.
    // An extra may itself be the quote hook or its metadata PDA.
    if (heads[1] && extras > MAX_HOOK_EXTRAS && extras <= MAX_HOOK_EXTRAS + 2) {
      const {accounts: [baseList]} = await readAccounts(connection, [heads[0]!.metadata]);
      if (baseList?.data.length && !baseList.owner.equals(heads[0]!.hook)) throw new Error('Invalid hook metadata owner');
      const count = baseList?.data.length ? inspectHookMetadata(baseList.data) : 0;
      if (startsAt(1, 2 + count)) extras -= 2;
    }
  } else if (startsAt(1, 0)) {
    extras -= 2;
  }
  if (extras > MAX_HOOK_EXTRAS) throw new MagpiPlanError('HookAccounts', action);
}

/**
 * The checks every flow that moves a pool's tokens shares: the mints still have
 * their recorded decimals, a Token-2022 pool comes with the caller's resolved
 * token context (the two mints, then the hook sections), and that context is
 * within what the program accepts.
 */
export async function requireTokenContext(connection: Reader, pool: Pool, tokenContext: AccountMeta[] | undefined, action: string): Promise<AccountMeta[] | undefined> {
  requireRecordedDecimals(pool, action);
  if (!isClassic(pool) && !tokenContext) throw new Error('This pool holds a Token-2022 mint. Resolve its transfer context with `resolveTokenContext` from `@magpi/sdk/core` for the exact amounts and pass it as `tokenContext`.');
  if (tokenContext) await requireHookExtras(connection, pool, tokenContext.slice(2), action);
  return tokenContext;
}

export type WalletTokens = {
  base: LpAsset;
  quote: LpAsset;
  /** Instructions to run before the Magpi instruction (create token accounts, wrap SOL). */
  before: TransactionInstruction[];
  /** Instructions to run after it (unwrap SOL). */
  after: TransactionInstruction[];
  /** Rent paid for token accounts this plan creates. */
  rentLamports: bigint;
  /** Always 0: a wrapped-SOL account created and closed in the same transaction is not counted as rent at all. */
  refundLamports: bigint;
  warnings: PlanWarning[];
};

/**
 * The owner's token accounts for a flow, with the instructions that make them usable
 * in the same transaction.
 *
 * `spend` is the most each token can leave the wallet (0 for flows that only receive).
 * A missing account is created. Wrapped SOL is topped up by exactly the shortfall
 * between `spend` and the account's balance. A wrapped-SOL account this plan had
 * to create is closed again at the end, so its rent and any unused SOL return to
 * the owner as native SOL; pass `unwrapSol` to force that either way. Such a
 * temporary account is funded by the owner (who gets the lamports back), even
 * when someone else pays for the rest, so the owner needs about 0.0015 SOL
 * for the moment; `unwrapSol: false` keeps the account and bills the payer.
 * `only` names the one token a flow touches (a one-sided fee claim): the other
 * token's account is neither created nor required.
 */
export function walletTokens(p: {
  pool: {base: Pick<Pool['base'], 'mint' | 'program' | 'vault'> & {accountBytes?: number}; quote: Pick<Pool['quote'], 'mint' | 'program' | 'vault'> & {accountBytes?: number}; rentForBytes: Pool['rentForBytes']}; owner: PublicKey; payer: PublicKey;
  /** The owner's token accounts as read with the pool snapshot (`null` when absent). */
  existing: {base: ChainAccount | null; quote: ChainAccount | null};
  spend: {base: bigint; quote: bigint};
  wrapSol?: boolean; unwrapSol?: boolean; only?: 'base' | 'quote';
}): WalletTokens {
  const before: TransactionInstruction[] = [], after: TransactionInstruction[] = [], warnings: PlanWarning[] = [];
  let rentLamports = 0n;
  const refundLamports = 0n;
  const side = (name: 'base' | 'quote'): LpAsset => {
    const token = p.pool[name], account = associatedTokenAddress(p.owner, token.mint, token.program);
    // A bare address holding only lamports is not a token account yet: it is created like a missing one.
    const found = p.existing[name], existing = found && found.data.length > 0 ? found : null;
    const spend = p.spend[name], isSol = token.mint.equals(WRAPPED_SOL_MINT);
    if (p.only && p.only !== name) return {mint: token.mint, vault: token.vault, recipient: account, program: token.program};
    const temporary = isSol && !existing && (p.unwrapSol ?? true);
    if (!existing) {
      // An account that is closed again at the end returns its rent to the owner, so the owner funds it.
      before.push(createAssociatedTokenAccountIdempotent({payer: temporary ? p.owner : p.payer, owner: p.owner, mint: token.mint, tokenProgram: token.program}));
      // A temporary account's rent comes back in the same transaction: it is not a cost of the plan.
      if (!temporary) rentLamports += p.pool.rentForBytes(token.accountBytes ?? TOKEN_ACCOUNT_BYTES);
    }
    const balance = tokenBalance(existing);
    if (spend > balance) {
      if (isSol && p.wrapSol !== false) before.push(...wrapSol({owner: p.owner, lamports: spend - balance}));
      else warnings.push(warning('walletBalanceShort', `The wallet holds ${balance} atoms of ${token.mint.toBase58()} but the plan may spend up to ${spend}; it fails if the amount actually needed exceeds the balance.`));
    }
    if (isSol && (p.unwrapSol ?? !existing)) {
      after.push(unwrapSol({owner: p.owner}));
    }
    return {mint: token.mint, vault: token.vault, recipient: account, program: token.program};
  };
  const base = side('base'), quote = side('quote');
  return {base, quote, before, after, rentLamports, refundLamports, warnings};
}

/** The owner's token account addresses for a pool's two tokens. */
export function walletTokenAddresses(tokens: {base: Pick<Pool['base'], 'mint' | 'program'>; quote: Pick<Pool['quote'], 'mint' | 'program'>}, owner: PublicKey): {base: PublicKey; quote: PublicKey} {
  return {base: associatedTokenAddress(owner, tokens.base.mint, tokens.base.program), quote: associatedTokenAddress(owner, tokens.quote.mint, tokens.quote.program)};
}
