/**
 * A tiny in-memory chain for tests: synthetic pool, page, position, mint and
 * sysvar accounts served through the one RPC method the SDK reads with.
 */
import {PublicKey, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY, SystemProgram, type AccountInfo, type Connection} from '@solana/web3.js';
import {emptyBinPage} from '../../core/src/exact-storage.js';
import {previewMove, type MarketAccount} from '../../core/src/market.js';
import {BASE, QUOTE, creditPosition, syntheticMarket, vault, withFundedPages} from '../../core/tests/support/synthetic-market.js';
import {TOKEN_PROGRAM} from '../../core/src/index.js';
import type {ChainAccount} from '../../src/client/accounts.js';
import {associatedTokenAddress} from '../../src/client/tokens.js';

export {BASE, QUOTE};
export const STEP = 10, ACTIVE = -2414, PAGE = -10;
export const OWNER = new PublicKey(Buffer.alloc(32, 9));
export const POSITION_ID = 1n;
export const BASE_DECIMALS = 9, QUOTE_DECIMALS = 6;
export const TIMESTAMP = 1_700_000_000n;
const rent = (bytes: number) => BigInt(128 + bytes) * 6960n;

const account = (key: PublicKey, owner: PublicKey, data: Buffer, lamports = rent(data.length)): ChainAccount => ({key, owner, data, lamports, executable: false});

function mint(key: PublicKey, decimals: number): ChainAccount {
  const data = Buffer.alloc(82); data[44] = decimals; data[45] = 1;
  return account(key, TOKEN_PROGRAM, data);
}
function tokenAccount(owner: PublicKey, mintKey: PublicKey, amount: bigint): ChainAccount {
  const data = Buffer.alloc(165); mintKey.toBuffer().copy(data, 0); owner.toBuffer().copy(data, 32); data.writeBigUInt64LE(amount, 64); data[108] = 1;
  return account(associatedTokenAddress(owner, mintKey), TOKEN_PROGRAM, data);
}
function clock(): ChainAccount {
  const data = Buffer.alloc(40); data.writeBigUInt64LE(1000n, 0); data.writeBigUInt64LE(5n, 16); data.writeBigInt64LE(TIMESTAMP, 32);
  return account(SYSVAR_CLOCK_PUBKEY, new PublicKey('Sysvar1111111111111111111111111111111111111'), data);
}
function rentSysvar(): ChainAccount {
  const data = Buffer.alloc(17); data.writeBigUInt64LE(3480n, 0); data.writeDoubleLE(2, 8); data[16] = 50;
  return account(SYSVAR_RENT_PUBKEY, new PublicKey('Sysvar1111111111111111111111111111111111111'), data);
}

export class MemoryChain {
  readonly accounts = new Map<string, ChainAccount>();
  slot = 500;
  calls = 0;
  /** Called before each read; lets a test change state between the calls of one read. */
  beforeRead: (() => void) | null = null;

  /** When set, reading an address the fixture never recorded is an error instead of "no account". */
  strict: Set<string> | null = null;

  /** Replay a fixture written by tools/record-snapshot.ts. */
  static fromFixture(fixture: {recordedSlot: number; accounts: Record<string, {owner: string; lamports: string; executable: boolean; data: string} | null>}): MemoryChain {
    const chain = new MemoryChain();
    chain.slot = fixture.recordedSlot;
    chain.strict = new Set(Object.keys(fixture.accounts));
    for (const [key, a] of Object.entries(fixture.accounts)) if (a) chain.set({key: new PublicKey(key), owner: new PublicKey(a.owner), data: Buffer.from(a.data, 'base64'), lamports: BigInt(a.lamports), executable: a.executable});
    return chain;
  }

  set(...list: ChainAccount[]) { for (const a of list) this.accounts.set(a.key.toBase58(), a); return this; }
  get(key: PublicKey) { return this.accounts.get(key.toBase58()) ?? null; }
  delete(key: PublicKey) { this.accounts.delete(key.toBase58()); }

  async getMultipleAccountsInfoAndContext(keys: PublicKey[]) {
    this.beforeRead?.();
    this.calls++;
    const value = keys.map(key => {
      if (this.strict && !this.strict.has(key.toBase58())) throw new Error(`Fixture does not record ${key.toBase58()}`);
      const a = this.get(key);
      return a ? ({owner: a.owner, data: Buffer.from(a.data), lamports: Number(a.lamports), executable: a.executable} as AccountInfo<Buffer>) : null;
    });
    return {context: {slot: this.slot}, value};
  }
  /** The chain as the `Connection` the client expects. */
  get connection(): Connection { return this as unknown as Connection; }
}

/**
 * A pool at bin -2414 (10 bp bins) with one position of 25 bins around it, one
 * 25-slot page, and a wallet holding both tokens. The position and page bytes
 * come from the SDK's own move preview, so they are what the program would write.
 */
export function poolWithPosition() {
  const market0 = syntheticMarket({step: STEP, active: ACTIVE, principalBase: 1_000_000n, principalQuote: 1_000_000n});
  const baseVault = vault(market0.key, BASE, 1_000_000n), quoteVault = vault(market0.key, QUOTE, 1_000_000n);
  const credit = creditPosition({market: market0.key, owner: OWNER, positionId: POSITION_ID, capacity: 25, creditBase: 1_000_000n, creditQuote: 1_000_000n});
  const empty = emptyBinPage({market: market0.key, pageIndex: PAGE, binStepBps: STEP, capacity: 25});
  const bins = Array.from({length: 25}, (_, i) => ACTIVE - 12 + i);
  const moved = previewMove({market: market0, baseVault, quoteVault, pages: [empty], anchor: [], timestamp: TIMESTAMP}, OWNER, credit, {
    positionId: POSITION_ID, expectedActiveBinId: ACTIVE, maxActiveBinSlippage: 0, sources: [], principalCreditBase: 1_000_000n, principalCreditQuote: 1_000_000n,
    targets: bins.map(id => ({id, weight: 100})), compoundFees: false, minBaseRedeployed: 0n, minQuoteRedeployed: 0n,
  });
  const market: MarketAccount = withFundedPages(market0, 25, [PAGE]);
  const chain = new MemoryChain().set(
    account(market.key, market.owner, market.data),
    account(baseVault.key, baseVault.owner, baseVault.data), account(quoteVault.key, quoteVault.owner, quoteVault.data),
    mint(BASE, BASE_DECIMALS), mint(QUOTE, QUOTE_DECIMALS), clock(), rentSysvar(),
    {...empty, data: moved.pagesAfter[0].data, lamports: rent(373 + 138 * 25)},
    {...credit, data: moved.positionAfter},
    tokenAccount(OWNER, BASE, 10_000_000n), tokenAccount(OWNER, QUOTE, 10_000_000n),
  );
  return {chain, pool: market.key, bins, rent};
}

export const SYSTEM = SystemProgram.programId;
