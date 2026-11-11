/**
 * The anchor of an Anchor Adaptive pool.
 *
 * An Anchor Adaptive pool prices each fill against one designated external
 * pool of the same pair (its anchor). The program reads that pool through
 * eight accounts, which every swap on the Magpi pool must carry. Once a pair's
 * anchor has been admitted, the pair's anchor record on chain names the
 * external pool, and the other accounts follow from that pool's own data.
 * `resolveAnchor` does that lookup so a caller only ever names the Magpi pool.
 *
 * Admitting a pair's FIRST anchor additionally needs launch proofs that are
 * found by searching the launch programs. That search is not done here: a
 * pool creator passes the eight accounts and the proofs explicitly.
 */
import {createHash} from 'node:crypto';
import {PublicKey, SYSVAR_CLOCK_PUBKEY} from '@solana/web3.js';
import {PROGRAM_ID} from '../../core/src/index.js';
import {AccountNotFoundError, readAccounts, type Reader} from './accounts.js';

/** External pool programs an anchor can live on. A minor release can add venues. */
export type AnchorVenue = 'pumpswap' | 'meteora-damm-v2' | 'raydium-cpmm';

export const ANCHOR_VENUES: Record<AnchorVenue, {template: number; program: PublicKey}> = {
  pumpswap: {template: 2, program: new PublicKey('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA')},
  'meteora-damm-v2': {template: 3, program: new PublicKey('cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG')},
  'raydium-cpmm': {template: 4, program: new PublicKey('CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C')},
};

const PUMPSWAP_GLOBAL_CONFIG = new PublicKey('ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw');
const PUMPSWAP_FEE_CONFIG = new PublicKey('5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx');

const ANCHOR_SEED = Buffer.from('magpi-anchor-v1');
const ANCHOR_RECORD_BYTES = 165;
const ANCHOR_DISCRIMINATOR = createHash('sha256').update('account:Anchor').digest().subarray(0, 8);

/** The admitted anchor of an Anchor Adaptive pool: its venue, source pool, revision and the eight accounts a quote or swap reads. */
export type AnchorContext = {
  /** The pair's anchor record (a Magpi account). */
  record: PublicKey;
  /** The external pool the pair is anchored to. */
  source: PublicKey;
  venue: AnchorVenue;
  /** Bumped by governance when the anchor's status changes. */
  revision: bigint;
  enabled: boolean;
  /** The eight accounts, in the order the program reads them. Record first. */
  keys: PublicKey[];
};

/** Canonical pair order: the base mint sorts below the quote mint by key bytes. */
export function canonicalPair(a: PublicKey, b: PublicKey): [PublicKey, PublicKey] {
  return Buffer.compare(a.toBuffer(), b.toBuffer()) < 0 ? [a, b] : [b, a];
}

/** The anchor record address of a pair (mints in either order). */
export function anchorAddress(mintA: PublicKey, mintB: PublicKey): PublicKey {
  const [base, quote] = canonicalPair(mintA, mintB);
  return PublicKey.findProgramAddressSync([ANCHOR_SEED, base.toBuffer(), quote.toBuffer()], PROGRAM_ID)[0];
}

const keyAt = (data: Buffer, offset: number) => new PublicKey(data.subarray(offset, offset + 32));

/**
 * The admitted anchor of a pair, or `null` when the pair has none.
 *
 * Fails closed when the record is malformed, belongs to another pair, or
 * names a pool the expected venue program does not own.
 */
export async function resolveAnchor(reader: Reader, mintA: PublicKey, mintB: PublicKey): Promise<AnchorContext | null> {
  const [base, quote] = canonicalPair(mintA, mintB);
  const record = anchorAddress(base, quote);
  const {accounts: [recordAccount]} = await readAccounts(reader, [record]);
  if (!recordAccount || recordAccount.data.length === 0) return null;
  const d = recordAccount.data;
  if (!recordAccount.owner.equals(PROGRAM_ID) || d.length !== ANCHOR_RECORD_BYTES || !d.subarray(0, 8).equals(ANCHOR_DISCRIMINATOR)) throw new Error(`Invalid anchor record ${record.toBase58()}`);
  if (!keyAt(d, 8).equals(base) || !keyAt(d, 40).equals(quote)) throw new Error(`Anchor record ${record.toBase58()} belongs to another pair`);
  const source = keyAt(d, 72), witness = keyAt(d, 104), revision = d.readBigUInt64LE(152), template = d[160], enabled = d[161] === 1;
  const venue = (Object.keys(ANCHOR_VENUES) as AnchorVenue[]).find(name => ANCHOR_VENUES[name].template === template);
  if (!venue) throw new Error(`Anchor record ${record.toBase58()} uses template ${template}, which this SDK does not know`);

  const {accounts: [pool]} = await readAccounts(reader, [source]);
  if (!pool) throw new AccountNotFoundError('Anchor source pool', source);
  if (!pool.owner.equals(ANCHOR_VENUES[venue].program)) throw new Error(`Anchor source pool ${source.toBase58()} is not owned by the ${venue} program`);
  const p = pool.data;
  let keys: PublicKey[];
  if (venue === 'pumpswap') {
    if (p.length < 203) throw new Error('PumpSwap pool account is too small');
    // pool, pool base vault, pool quote vault, global config, fee config, base mint, LP mint (the lock witness)
    keys = [record, source, keyAt(p, 139), keyAt(p, 171), PUMPSWAP_GLOBAL_CONFIG, PUMPSWAP_FEE_CONFIG, keyAt(p, 43), witness];
  } else if (venue === 'meteora-damm-v2') {
    if (p.length < 296) throw new Error('DAMM v2 pool account is too small');
    // pool, vault A, vault B, mint A, mint B, clock, and the pool again as the lock witness
    keys = [record, source, keyAt(p, 232), keyAt(p, 264), keyAt(p, 168), keyAt(p, 200), SYSVAR_CLOCK_PUBKEY, source];
  } else {
    if (p.length < 232) throw new Error('Raydium CPMM pool account is too small');
    // pool, vault 0, vault 1, fee config, mint 0, mint 1, and the locked-liquidity record (the lock witness)
    keys = [record, source, keyAt(p, 72), keyAt(p, 104), keyAt(p, 8), keyAt(p, 168), keyAt(p, 200), witness];
  }
  return {record, source, venue, revision, enabled, keys};
}
