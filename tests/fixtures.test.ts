/**
 * Replays of recorded pools (tests/fixtures, written by tools/record-snapshot.ts).
 *
 * Each fixture holds the raw accounts of a pool at one slot and what the
 * program paid out when one swap each way was simulated on chain at that
 * moment. The SDK's quote must equal that payout to the atom.
 *
 * The current recordings come from a local validator running the upgraded
 * program, because no pool of the new layout is on mainnet yet. The external
 * accounts in them (the mints and the anchor's pool) are mainnet data.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ComputeBudgetProgram, PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, type TransactionInstruction} from '@solana/web3.js';
import {PROGRAM_ID} from '../core/src/index.js';
import {decodeInstruction} from '../core/src/market.js';
import {Magpi, MagpiPlanError, associatedTokenAddress, TOKEN_PROGRAM, anchorAddress, describePosition, poolPrice, strategies} from '../src/index.js';
import {ANCHOR_VENUES, ASSOCIATED_TOKEN_PROGRAM} from './support/internal.js';
import {MemoryChain} from './support/chain.js';

type Fixture = Parameters<typeof MemoryChain.fromFixture>[0] & {pool: string; owner: string; positionId: string; swaps: Record<'base' | 'quote', {amountInAtoms: string; receivedAtoms?: string | null; planError?: string}>};
const load = (name: string): Fixture => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const names = (instructions: TransactionInstruction[]) => instructions.map(ix =>
  ix.programId.equals(PROGRAM_ID) ? decodeInstruction(ix.data).name : ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM) ? 'create_token_account' : ix.programId.equals(SystemProgram.programId) ? 'system_transfer'
    : ix.programId.equals(TOKEN_PROGRAM) ? 'token' : ix.programId.equals(ComputeBudgetProgram.programId) ? 'compute_budget' : 'other');

function setup(name: string) {
  const fixture = load(name), chain = MemoryChain.fromFixture(fixture);
  return {fixture, chain, magpi: new Magpi(chain.connection), pool: new PublicKey(fixture.pool), owner: new PublicKey(fixture.owner), positionId: BigInt(fixture.positionId)};
}

test('Anchor Adaptive pool: the anchor is found from the pool alone and quotes equal the on-chain payout', async () => {
  const {fixture, chain, magpi, pool, owner} = setup('anchor-adaptive-raydium-cpmm');
  const snapshot = await magpi.pool(pool);
  assert.equal(snapshot.state.policy.kind, 'anchorAdaptive');
  const anchor = snapshot.anchor!;
  assert.equal(anchor.venue, 'raydium-cpmm'); assert.ok(anchor.enabled); assert.equal(anchor.keys.length, 8);
  assert.ok(anchor.keys[0].equals(anchorAddress(snapshot.base.mint, snapshot.quote.mint))); assert.ok(anchor.keys[1].equals(anchor.source));
  // Slots 5 and 6 are the external pool's two mints: the same pair as the Magpi pool.
  assert.deepEqual([anchor.keys[5], anchor.keys[6]].map(k => k.toBase58()).sort(), [snapshot.base.mint, snapshot.quote.mint].map(k => k.toBase58()).sort());
  assert.ok(anchor.accounts[1].owner.equals(ANCHOR_VENUES['raydium-cpmm'].program));
  assert.equal(snapshot.context.anchor.length, 8); assert.ok(poolPrice(snapshot) > 0);
  const fees: number[] = [];
  for (const sell of ['base', 'quote'] as const) {
    const recorded = fixture.swaps[sell];
    const quote = await magpi.quote({pool, user: owner, sell, amountInAtoms: BigInt(recorded.amountInAtoms)});
    assert.equal(quote.amountOutAtoms.toString(), recorded.receivedAtoms, `sell ${sell}`);
    assert.ok(quote.anchor); assert.equal(quote.anchor.fallback, quote.anchor.targetShortfallAtoms > 0n, 'a fill below the anchor target is a fallback fill');
    assert.ok(quote.feeMint.equals(quote.sellMint)); assert.equal(quote.feeAtoms, quote.lpFeeAtoms + quote.protocolFeeAtoms);
    // A plan never carries a fee of 1% or more without saying so.
    const plan = await magpi.plan.swap({pool, user: owner, sell, amountInAtoms: BigInt(recorded.amountInAtoms)});
    assert.equal(plan.warnings.some(w => w.code === 'highFee'), quote.effectiveFeeBps >= 100, `fee warning, sell ${sell} at ${quote.effectiveFeeBps} bps`);
    fees.push(quote.effectiveFeeBps);
  }
  assert.ok(fees.some(bps => bps >= 100), 'the recorded pool has a direction where the fee makes up the gap to the anchor');
  // Selling wrapped SOL the wallet does not hold wraps exactly the shortfall in the same transaction.
  const plan = await magpi.plan.swap({pool, user: owner, sell: 'base', amountInAtoms: BigInt(fixture.swaps.base.amountInAtoms)});
  assert.equal(plan.transactions.length, 1); assert.equal(names(plan.transactions[0].instructions).at(-1), 'swap');
  // The swap carries all eight anchor accounts, in order.
  const keys = plan.transactions[0].instructions.at(-1)!.keys.map(k => k.pubkey.toBase58());
  const first = keys.indexOf(anchor.keys[0].toBase58());
  assert.deepEqual(keys.slice(first, first + 8), anchor.keys.map(k => k.toBase58()));
  // The wallet's wrapped-SOL account exists but holds less than the sale: exactly the difference is wrapped, and the account stays open.
  const held = chain.get(associatedTokenAddress(owner, snapshot.base.mint))!.data.readBigUInt64LE(64), sale = BigInt(fixture.swaps.base.amountInAtoms);
  assert.ok(held < sale);
  assert.deepEqual(names(plan.transactions[0].instructions), ['system_transfer', 'token', 'swap']);
  assert.equal(plan.transactions[0].instructions[0].data.readBigUInt64LE(4), sale - held);
});

test('Regime Adaptive pool: quotes equal the on-chain payout, and a side with no liquidity says so', async () => {
  const {fixture, magpi, pool, owner} = setup('regime-adaptive-sol-usdc');
  const snapshot = await magpi.pool(pool);
  assert.equal(snapshot.state.policy.kind, 'regimeAdaptive'); assert.equal(snapshot.anchor, null);
  const quote = await magpi.quote({pool, user: owner, sell: 'quote', amountInAtoms: BigInt(fixture.swaps.quote.amountInAtoms)});
  assert.equal(quote.amountOutAtoms.toString(), fixture.swaps.quote.receivedAtoms);
  assert.ok(quote.buyBase); assert.ok(quote.price > poolPrice(snapshot), 'a buy fills at or above the active bin, plus the fee');
  // This pool holds asks only: there are no bids to sell into, and the SDK says that instead of a bare decoder error.
  assert.deepEqual(snapshot.funded.quote, []);
  await assert.rejects(magpi.quote({pool, user: owner, sell: 'base', amountInAtoms: 1_000n}), /no bids to sell into/);
});

for (const name of ['anchor-adaptive-raydium-cpmm', 'regime-adaptive-sol-usdc']) {
  test(`${name}: every liquidity flow plans as one transaction from real state`, async () => {
    const {magpi, pool, owner, positionId} = setup(name);
    const target = {pool, owner, positionId};
    const {pool: snapshot, position} = await magpi.position(target);
    const summary = describePosition(snapshot, position!);
    assert.equal(summary.rows, position!.bins.length); assert.ok(summary.range!.lowerPrice < summary.range!.upperPrice); assert.ok(summary.valueInQuote > 0);
    const exit = await magpi.plan.exit(target);
    assert.equal(exit.transactions.length, 1); assert.deepEqual(names(exit.transactions[0].instructions).filter(n => n !== 'token'), ['remove_liquidity', 'claim_swap_fee', 'close_position']);
    assert.deepEqual(exit.preview.value.principal, {baseAtoms: summary.principal.baseAtoms, quoteAtoms: summary.principal.quoteAtoms});
    assert.equal(exit.rent.refundedLamports, summary.rentLamports);
    const recentre = await magpi.plan.recentre(target);
    assert.equal(recentre.transactions.length, 1); assert.ok(names(recentre.transactions[0].instructions).includes('move_liquidity'));
    assert.ok(!names(recentre.transactions[0].instructions).some(n => n === 'remove_liquidity' || n === 'close_position' || n === 'initialize_position'), 'a re-range never withdraws or reopens');
    assert.equal(recentre.rent.pageLamports, 0n); assert.ok(recentre.preview.to!.inRange);
    // A one-sided position cannot fill both sides of the price, and the plan says so instead of shrinking silently.
    assert.equal(recentre.preview.to!.binCount < recentre.preview.requested!.binCount, recentre.warnings.some(w => w.code === 'partialPlacement'));
    const claim = await magpi.plan.settleFees(target);
    assert.deepEqual(names(claim.transactions[0].instructions), ['claim_swap_fee']);
    assert.deepEqual(claim.preview.feesBefore, {baseAtoms: summary.unclaimedFees.baseAtoms, quoteAtoms: summary.unclaimedFees.quoteAtoms});
    // One atom per side cannot open a bin: the planner refuses offline, with a reason, instead of failing on chain.
    await assert.rejects(magpi.plan.openPosition({pool, owner, range: {below: 3, above: 3}, maxBaseAtoms: 1n, maxQuoteAtoms: 1n}),
      (error: unknown) => error instanceof MagpiPlanError && error.code === 'NoTarget' && /Opening the position would fail: NoTarget\. No requested bin/.test(error.message));
    // The example strategy holds while the price is near the middle and acts with a single move once it has drifted.
    const middle = Math.floor((summary.range!.lowerBin + summary.range!.upperBin) / 2), drift = Math.abs(summary.range!.activeBin - middle);
    const hold = await strategies.evaluate(magpi, strategies.recentreOnDrift, target, {maxDriftBins: drift});
    assert.equal(hold.action, 'hold');
    if (drift > 0) {
      const act = await strategies.evaluate(magpi, strategies.recentreOnDrift, target, {maxDriftBins: drift - 1});
      assert.equal(act.action, 'act'); if (act.action === 'act') assert.equal(act.plan.action, 'recentre');
    }
  });
}

void SYSVAR_CLOCK_PUBKEY;
