/**
 * Spread a recorded pool's liquidity over chosen bins, for tests that need
 * several funded pages. The page, position and pool bytes come from the SDK's
 * own move preview, so they are what the program would write.
 */
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {emptyBinPage, grownBinPage} from '../../core/src/exact-storage.js';
import {PROGRAM_ID} from '../../core/src/index.js';
import {pageAddress, positionAddress, previewMove} from '../../core/src/market.js';
import {decodePosition} from '../../core/src/state.js';
import {Magpi} from '../../src/index.js';
import {MemoryChain} from './chain.js';

const rent = (bytes: number) => BigInt(128 + bytes) * 6960n;

/** The recorded SOL/USDC pool after moving each listed position (and its credit) onto `targets`. */
export async function spreadFixture(moves: {positionId: bigint; targets: number[]}[]) {
  const fixture = JSON.parse(readFileSync(new URL('../fixtures/regime-adaptive-sol-usdc.json', import.meta.url), 'utf8'));
  const pool = new PublicKey(fixture.pool), owner = new PublicKey(fixture.owner);
  const chain = MemoryChain.fromFixture(fixture);
  chain.strict = null;
  const magpi = new Magpi(chain.connection);
  for (const move of moves) {
    const pageIds = [...new Set(move.targets.map(bin => Math.floor(bin / 256)))];
    const {pool: snapshot, position} = await magpi.position({pool, owner, positionId: move.positionId}, {pages: () => pageIds});
    const pages = [...snapshot.pages.entries()].sort((a, b) => a[0] - b[0]).map(([id, account]) => account
      ? grownBinPage(account, Math.min(256 - account.data.readUInt16LE(44), move.targets.length))
      : emptyBinPage({market: pool, pageIndex: id, binStepBps: snapshot.state.step, capacity: move.targets.length}));
    const roomy = {...position!.account, data: Buffer.concat([position!.account.data.subarray(0, 216 + 92 * position!.state.count), Buffer.alloc(92 * 300)])};
    roomy.data.writeUInt16LE(position!.state.count + 300, 82);
    const credit = position!.state.principalCredit;
    const out = previewMove({...snapshot.context, pages}, owner, roomy, {
      positionId: move.positionId, expectedActiveBinId: snapshot.state.active, maxActiveBinSlippage: 0,
      sources: position!.bins.map(id => ({id, fractionPpm: 1_000_000})), ...(credit.base ? {principalCreditBase: credit.base} : {}), ...(credit.quote ? {principalCreditQuote: credit.quote} : {}),
      targets: move.targets.map(id => ({id, weight: 100})), compoundFees: false, minBaseRedeployed: 0n, minQuoteRedeployed: 0n,
    }) as ReturnType<typeof previewMove> & {fundedBinDelta: bigint; marketPrincipalBaseAfter: bigint; marketPrincipalQuoteAfter: bigint; marketFeeBaseAfter: bigint; marketFeeQuoteAfter: bigint};
    for (const page of out.pagesAfter) chain.set({key: pageAddress(pool, page.id), owner: PROGRAM_ID, data: page.data, lamports: rent(page.data.length), executable: false});
    const count = out.positionAfter.readUInt16LE(80), data = Buffer.from(out.positionAfter.subarray(0, 216 + 92 * count));
    data.writeUInt16LE(count, 82);
    chain.set({...position!.account, data, lamports: rent(data.length)});
    const market = chain.get(pool)!, bytes = Buffer.from(market.data);
    bytes.writeUInt32LE(bytes.readUInt32LE(208) + Number(out.fundedBinDelta), 208);
    bytes.writeBigUInt64LE(out.marketPrincipalBaseAfter, 236); bytes.writeBigUInt64LE(out.marketPrincipalQuoteAfter, 244);
    bytes.writeBigUInt64LE(out.marketFeeBaseAfter, 268); bytes.writeBigUInt64LE(out.marketFeeQuoteAfter, 276);
    chain.set({...market, data: bytes});
  }
  // Rebuild the pool's page directory from the owner's positions.
  const market = chain.get(pool)!, bytes = Buffer.from(market.data), root = bytes.length - 1040, active = bytes.readInt32LE(204);
  bytes.fill(0, root);
  const flag = (side: number, page: number) => {
    const index = page + 2048, word = Math.floor(index / 64), at = root + side + word * 8, summary = root + side + 512;
    bytes.writeBigUInt64LE(bytes.readBigUInt64LE(at) | (1n << BigInt(index % 64)), at);
    bytes.writeBigUInt64LE(bytes.readBigUInt64LE(summary) | (1n << BigInt(word)), summary);
  };
  for (const id of [1n, 2n]) {
    const account = chain.get(positionAddress(pool, owner, id));
    if (!account) continue;
    for (const row of decodePosition(account).rows) {
      if (row.id === active) throw new Error('keep targets off the active bin');
      flag(row.id > active ? 0 : 520, Math.floor(row.id / 256));
    }
  }
  chain.set({...market, data: bytes});
  const pageOf = (key: PublicKey) => { for (let i = -2048; i < 2048; i++) if (pageAddress(pool, i).equals(key)) return i; return null; };
  return {chain, magpi: new Magpi(chain.connection), pool, owner, active, pageOf};
}
