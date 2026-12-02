/**
 * Loading a position together with its pool, at one slot.
 */
import type {Connection, PublicKey} from '@solana/web3.js';
import {PROGRAM_ID} from '../../core/src/index.js';
import {positionAddress} from '../../core/src/market.js';
import {decodePosition} from '../../core/src/state.js';
import {IncoherentReadError, readAccounts, type ChainAccount, type Reader} from './accounts.js';
import {pagesOfBins, type FundedPages} from './directory.js';
import {loadPool, type LoadPoolOptions, type Pool, type PoolState} from './pool.js';

/** The decoded position account. `rows` are the bins it holds, sorted by bin id. */
export type PositionState = ReturnType<typeof decodePosition>;

/** A position as read at one slot: its address, owner, id, bins and decoded state. */
export type Position = {
  /** The position account. */
  address: PublicKey;
  owner: PublicKey;
  positionId: bigint;
  account: ChainAccount;
  state: PositionState;
  /** Bin ids the position holds, ascending. */
  bins: number[];
};

const SYSTEM_PROGRAM = '11111111111111111111111111111111';

/** True when no position account exists at the address (a bare, lamports-only address counts as absent). */
export const isAbsentAccount = (account: ChainAccount | null | undefined): boolean =>
  !account || (account.owner.toBase58() === SYSTEM_PROGRAM && account.data.length === 0);

function toPosition(account: ChainAccount, expected: {market: PublicKey; owner: PublicKey; positionId: bigint}): Position {
  const state = decodePosition(account, expected);
  return {address: account.key, owner: expected.owner, positionId: expected.positionId, account, state, bins: state.rows.map(row => row.id)};
}

/** Options for reading a position with its pool. */
export type LoadPositionOptions = {
  /** More pages to read with the snapshot, decided from the pool and position as read. */
  pages?: (pool: PoolState, position: PositionState | null, funded: FundedPages, poolAccount: ChainAccount) => readonly number[];
  extra?: LoadPoolOptions['extra'];
};

/**
 * Load a pool and one of its positions at one slot.
 *
 * The snapshot holds the pages of every bin the position holds, plus whatever
 * `options.pages` asks for. `position` is `null` when the account does not
 * exist; `positionAccount` is then whatever sits at the address (possibly a
 * lamports-only account, whose lamports count toward rent).
 */
export async function loadPosition(
  connection: Reader,
  p: {pool: PublicKey; owner: PublicKey; positionId: bigint},
  options: LoadPositionOptions = {},
): Promise<{pool: Pool; position: Position | null; positionAccount: ChainAccount | null}> {
  const address = positionAddress(p.pool, p.owner, p.positionId);
  const expected = {market: p.pool, owner: p.owner, positionId: p.positionId};
  let known = (await readAccounts(connection, [address])).accounts[0];
  for (let attempt = 0; attempt < 5; attempt++) {
    const knownState = isAbsentAccount(known) ? null : decodePosition(known!, expected);
    const wanted = (state: PoolState, funded: FundedPages, poolAccount: ChainAccount, position: PositionState | null) =>
      [...new Set([...pagesOfBins((position?.rows ?? []).map(row => row.id)), ...(options.pages?.(state, position, funded, poolAccount) ?? [])])].sort((a, b) => a - b);
    const pool = await loadPool(connection, p.pool, {pages: (state, funded, poolAccount) => wanted(state, funded, poolAccount, knownState), extra: state => [address, ...(typeof options.extra === 'function' ? options.extra(state) : options.extra ?? [])]});
    const account = pool.extras.get(address.toBase58()) ?? null;
    const position = isAbsentAccount(account) ? null : toPosition(account!, expected);
    // The position may have changed between the first read and the snapshot: every page it needs now must be in the snapshot.
    if (wanted(pool.state, pool.funded, pool.account, position?.state ?? null).every(page => pool.pages.has(page))) return {pool, position, positionAccount: account};
    known = account;
  }
  throw new IncoherentReadError(`Position ${address.toBase58()} kept changing while it was being read; retry`);
}

// Position accounts retain their layout and contain only the market address.
// The three permanently occupied pre-upgrade markets cannot settle liquidity.
const retiredMarkets = new Set([
  '5rykGVFvFxeUmEe3mk9vSPhXoNcaxSMHQ4TAcYKSbVDm',
  '9GWrXUu66v16uqZqjFcJe9wLgnwNX9B1CzcbBpfyoNxe',
  '51hXt3JJ8YQCe1gS9MGVPFTKxCQxacgMb8dpXAwAmZ3A',
]);

/**
 * Every position an owner holds, optionally in one pool.
 * Uses `getProgramAccounts`, which some RPC providers restrict.
 */
export async function findPositions(
  connection: Pick<Connection, 'getProgramAccounts'>,
  p: {owner: PublicKey; pool?: PublicKey},
): Promise<{address: PublicKey; pool: PublicKey; positionId: bigint; state: PositionState}[]> {
  if (p.pool && retiredMarkets.has(p.pool.toBase58())) return [];
  const found = await connection.getProgramAccounts(PROGRAM_ID, {
    commitment: 'confirmed',
    filters: [{memcmp: {offset: 8, bytes: p.owner.toBase58()}}, ...(p.pool ? [{memcmp: {offset: 40, bytes: p.pool.toBase58()}}] : [])],
  });
  const positions: {address: PublicKey; pool: PublicKey; positionId: bigint; state: PositionState}[] = [];
  for (const {pubkey, account} of found) {
    try {
      const state = decodePosition({key: pubkey, owner: account.owner, data: Buffer.from(account.data)});
      if (state.owner.equals(p.owner) && !retiredMarkets.has(state.market.toBase58())) positions.push({address: pubkey, pool: state.market, positionId: state.positionId, state});
    } catch { /* another account type with the same bytes at this offset */ }
  }
  return positions.sort((a, b) => a.pool.toBase58().localeCompare(b.pool.toBase58()) || (a.positionId < b.positionId ? -1 : 1));
}
