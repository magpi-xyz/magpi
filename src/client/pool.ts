/**
 * Loading a pool: everything a quote, a preview or a plan needs, read at one slot.
 */
import {PublicKey, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY, type Connection} from '@solana/web3.js';
import {PROGRAM_ID, TOKEN_PROGRAM} from '../../core/src/index.js';
import {pageAddress, type MarketAccount, type SnapshotContext} from '../../core/src/market.js';
import {decodeMarket} from '../../core/src/state.js';
import {AccountNotFoundError, IncoherentReadError, readAccounts, type ChainAccount, type Reader} from './accounts.js';
import {resolveAnchor, type AnchorContext} from './anchor.js';
import {fundedPages, pagesOfBins, swapPages, type FundedPages} from './directory.js';
import {mintDecimals, walletAccountBytes} from './tokens.js';

/** The decoded pool account. Amounts are token atoms; rates are parts per billion. */
export type PoolState = ReturnType<typeof decodeMarket>;

/** One of a pool's two tokens: mint, token program, decimals and vault. */
export type PoolToken = {
  mint: PublicKey;
  /** Token program that owns the mint (classic SPL Token or Token-2022). */
  program: PublicKey;
  decimals: number;
  /** The pool's vault for this token. */
  vault: PublicKey;
  /** Atoms held by the vault. */
  vaultBalance: bigint;
  /** Size in bytes of a wallet's token account for this mint (165 unless a Token-2022 mint needs more). */
  accountBytes: number;
};

/** A pool as read at one slot: decoded state, both tokens, the pages read, the anchor and the rent parameters. */
export type Pool = {
  /** The pool account. */
  address: PublicKey;
  /** Slot of the coherent read. Everything below is as of this slot. */
  slot: number;
  /** Cluster time (unix seconds) at that slot. */
  timestamp: bigint;
  account: ChainAccount;
  state: PoolState;
  base: PoolToken;
  quote: PoolToken;
  /** Pages that hold liquidity, from the pool's own directory. */
  funded: FundedPages;
  /** Pages read in this snapshot. `null` means the page does not exist on chain. */
  pages: Map<number, ChainAccount | null>;
  /** The admitted anchor and its accounts (Anchor Adaptive pools only). */
  anchor: (AnchorContext & {accounts: ChainAccount[]}) | null;
  /** Extra accounts requested with the read, keyed by address. */
  extras: Map<string, ChainAccount | null>;
  /** Rent-exempt minimum for an account of `bytes`, from the cluster's rent parameters at this slot. */
  rentForBytes: (bytes: number) => bigint;
  /** Context for the SDK's quotes and previews, holding every existing page of this snapshot. */
  context: SnapshotContext;
};

/** Which pages to read with the pool. */
export type PageSelection =
  /** Every page that holds liquidity (default). */
  | 'funded'
  /** No pages. */
  | 'none'
  /** Only the pages a swap in this direction can fill. */
  | {swap: 'buyBase' | 'sellBase'}
  /** These page indexes exactly (missing ones are reported as `null`). */
  | {pages: readonly number[]}
  /** The pages that hold these bin ids. */
  | {bins: readonly number[]}
  /** Decide from the pool as read (called again if the pool changed). */
  | ((state: PoolState, funded: FundedPages, account: ChainAccount) => readonly number[]);

/** Options for reading a pool: which pages, extra accounts and a known anchor. */
export type LoadPoolOptions = {
  pages?: PageSelection;
  /** Other accounts to read at the same slot (a position, token accounts). May depend on the pool's mints and token programs. */
  extra?: readonly PublicKey[] | ((state: PoolState) => readonly PublicKey[]);
  /** Skip the anchor lookup by passing a context resolved earlier for this pair. */
  anchor?: AnchorContext | null;
};

const MAX_ATTEMPTS = 5;

function selectPages(selection: PageSelection | undefined, state: PoolState, funded: FundedPages, account: ChainAccount): number[] {
  const pick = (): readonly number[] => {
    if (selection === undefined || selection === 'funded') return funded.all;
    if (selection === 'none') return [];
    if (typeof selection === 'function') return selection(state, funded, account);
    if ('swap' in selection) return swapPages(funded, state.active, selection.swap === 'buyBase');
    if ('pages' in selection) return selection.pages;
    return pagesOfBins(selection.bins);
  };
  const pages = [...new Set(pick())].sort((a, b) => a - b);
  for (const page of pages) if (!Number.isInteger(page) || page < -2048 || page > 2047) throw new Error(`Invalid page index ${page}`);
  return pages;
}

function rentFunction(rent: ChainAccount): (bytes: number) => bigint {
  if (rent.data.length < 17) throw new Error('Invalid rent sysvar');
  const lamportsPerByteYear = rent.data.readBigUInt64LE(0), threshold = rent.data.readDoubleLE(8);
  return bytes => {
    if (!Number.isInteger(bytes) || bytes < 0) throw new Error('Invalid account size');
    return BigInt(Math.floor(Number(BigInt(128 + bytes) * lamportsPerByteYear) * threshold));
  };
}

const asMarketAccount = (a: ChainAccount): MarketAccount => ({key: a.key, owner: a.owner, data: a.data});

/**
 * Load a pool as it stood at one slot.
 *
 * One RPC call reads the pool, both vaults and mints, the cluster clock and
 * rent parameters, the selected pages, the anchor accounts of an Anchor
 * Adaptive pool, and any `extra` accounts. A first, cheap read of the pool
 * alone only tells which keys to ask for; the returned pool is the one read
 * together with the rest. If a trade lands in between and changes which pages
 * are needed, the read repeats.
 */
export async function loadPool(connection: Reader, address: PublicKey, options: LoadPoolOptions = {}): Promise<Pool> {
  let known = (await readAccounts(connection, [address])).accounts[0];
  let anchorContext: AnchorContext | null | undefined = options.anchor;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (!known) throw new AccountNotFoundError('Pool', address);
    if (!known.owner.equals(PROGRAM_ID)) throw new Error(`${address.toBase58()} is not a Magpi pool (owner ${known.owner.toBase58()})`);
    const state = decodeMarket(asMarketAccount(known));
    const pageIds = selectPages(options.pages, state, fundedPages(known.data), known);
    if (state.policy.kind === 'anchorAdaptive' && anchorContext === undefined) anchorContext = await resolveAnchor(connection, state.baseMint, state.quoteMint);
    if (state.policy.kind === 'anchorAdaptive' && !anchorContext) throw new Error(`Anchor Adaptive pool ${address.toBase58()} has no admitted anchor record for its pair`);
    const anchorKeys = state.policy.kind === 'anchorAdaptive' ? anchorContext!.keys : [];
    const extraKeys = [...(typeof options.extra === 'function' ? options.extra(state) : options.extra ?? [])];
    const fixed = [address, state.baseVault, state.quoteVault, state.baseMint, state.quoteMint, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY];
    const keys = [...fixed, ...anchorKeys, ...pageIds.map(id => pageAddress(address, id)), ...extraKeys];
    const {slot, accounts} = await readAccounts(connection, keys, {sentinel: address});
    const [pool, baseVault, quoteVault, baseMint, quoteMint, clock, rent] = accounts;
    if (!pool) throw new AccountNotFoundError('Pool', address);
    const fresh = decodeMarket(asMarketAccount(pool));
    const funded = fundedPages(pool.data);
    const again = selectPages(options.pages, fresh, funded, pool);
    if (again.length !== pageIds.length || again.some((id, i) => id !== pageIds[i])) { known = pool; continue; }
    if (!baseVault || !quoteVault) throw new AccountNotFoundError('Pool vault', baseVault ? fresh.quoteVault : fresh.baseVault);
    if (!baseMint || !quoteMint) throw new AccountNotFoundError('Pool mint', baseMint ? fresh.quoteMint : fresh.baseMint);
    if (!clock || !rent) throw new AccountNotFoundError('Cluster sysvar');

    let at = fixed.length;
    const anchorAccounts = anchorKeys.map((key, i) => {
      const account = accounts[at + i];
      if (!account) throw new AccountNotFoundError('Anchor account', key);
      return account;
    });
    at += anchorKeys.length;
    const pages = new Map<number, ChainAccount | null>(pageIds.map((id, i) => [id, accounts[at + i]]));
    at += pageIds.length;
    const extras = new Map<string, ChainAccount | null>(extraKeys.map((key, i) => [key.toBase58(), accounts[at + i]]));

    const token2022 = !fresh.baseProgram.equals(TOKEN_PROGRAM) || !fresh.quoteProgram.equals(TOKEN_PROGRAM);
    const timestamp = clock.data.readBigInt64LE(32);
    const context: SnapshotContext = {
      market: asMarketAccount(pool),
      baseVault: asMarketAccount(baseVault),
      quoteVault: asMarketAccount(quoteVault),
      pages: pageIds.flatMap(id => { const page = pages.get(id); return page ? [asMarketAccount(page)] : []; }),
      anchor: anchorAccounts.map(asMarketAccount),
      timestamp,
      ...(token2022 ? {tokenMints: [asMarketAccount(baseMint), asMarketAccount(quoteMint)], clock: asMarketAccount(clock)} : {}),
    };
    const token = (mint: ChainAccount, program: PublicKey, vault: ChainAccount): PoolToken =>
      ({mint: mint.key, program, decimals: mintDecimals(mint), vault: vault.key, vaultBalance: vault.data.readBigUInt64LE(64), accountBytes: walletAccountBytes(mint)});
    return {
      address, slot, timestamp, account: pool, state: fresh,
      base: token(baseMint, fresh.baseProgram, baseVault),
      quote: token(quoteMint, fresh.quoteProgram, quoteVault),
      funded, pages,
      // Revision and status come from the record as read in this snapshot, not from the earlier lookup.
      anchor: anchorContext && state.policy.kind === 'anchorAdaptive'
        ? {...anchorContext, revision: anchorAccounts[0].data.readBigUInt64LE(152), enabled: anchorAccounts[0].data[161] === 1, accounts: anchorAccounts} : null,
      extras, rentForBytes: rentFunction(rent), context,
    };
  }
  throw new IncoherentReadError(`Pool ${address.toBase58()} kept changing while it was being read; retry`);
}

/** The snapshot context restricted to some of the pool's loaded pages (ascending). */
export function contextForPages(pool: Pool, pageIds: readonly number[]): SnapshotContext {
  const pages: MarketAccount[] = [];
  for (const id of [...new Set(pageIds)].sort((a, b) => a - b)) {
    if (!pool.pages.has(id)) throw new Error(`Page ${id} was not loaded with this pool snapshot`);
    const page = pool.pages.get(id);
    if (page) pages.push(asMarketAccount(page));
  }
  return {...pool.context, pages};
}

/**
 * Every Magpi pool of a pair (mints in either order), decoded.
 * Uses `getProgramAccounts`, which some RPC providers restrict.
 */
export async function findPools(connection: Pick<Connection, 'getProgramAccounts'>, mintA: PublicKey, mintB: PublicKey): Promise<{address: PublicKey; state: PoolState}[]> {
  const [base, quote] = Buffer.compare(mintA.toBuffer(), mintB.toBuffer()) < 0 ? [mintA, mintB] : [mintB, mintA];
  const found = await connection.getProgramAccounts(PROGRAM_ID, {
    commitment: 'confirmed',
    filters: [{memcmp: {offset: 8, bytes: base.toBase58()}}, {memcmp: {offset: 40, bytes: quote.toBase58()}}],
  });
  const pools: {address: PublicKey; state: PoolState}[] = [];
  for (const {pubkey, account} of found) {
    try { pools.push({address: pubkey, state: decodeMarket({key: pubkey, owner: account.owner, data: Buffer.from(account.data)})}); }
    catch { /* not a pool this SDK reads: another account of the same pair (its anchor record), or a pool created under an earlier account layout */ }
  }
  return pools.sort((a, b) => a.state.step - b.state.step || a.state.minimum - b.state.minimum);
}
