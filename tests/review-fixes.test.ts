/** Behaviour pinned after the independent review: reachable states the first version dead-ended or misreported in. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PublicKey, SystemProgram, type TransactionInstruction} from '@solana/web3.js';
import {PROGRAM_ID} from '../core/src/index.js';
import {ALL, decodeInstruction, pageAddress, positionAddress} from '../core/src/market.js';
import {creditPosition, syntheticMarket, vault} from '../core/tests/support/synthetic-market.js';
import {Magpi, MagpiPlanError, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, associatedTokenAddress, describePosition, strategies} from '../src/index.js';
import {ASSOCIATED_TOKEN_PROGRAM, vaultAccountBytes, walletAccountBytes} from './support/internal.js';
import {ACTIVE, BASE, MemoryChain, OWNER, PAGE, POSITION_ID, QUOTE, STEP, poolWithPosition} from './support/chain.js';

const names = (instructions: TransactionInstruction[]) => instructions.map(ix =>
  ix.programId.equals(PROGRAM_ID) ? decodeInstruction(ix.data).name : ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM) ? 'create_token_account' : 'other');
const args = (ix: TransactionInstruction) => decodeInstruction(ix.data).args as Record<string, unknown>;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const rent = (bytes: number) => BigInt(128 + bytes) * 6960n;

/** The same pool, but the owner's position holds no bins: only principal credit (as after a move parked everything). */
function creditOnly() {
  const {chain, pool} = poolWithPosition();
  const market = syntheticMarket({step: STEP, active: ACTIVE, principalBase: 1_000_000n, principalQuote: 1_000_000n});
  const existing = chain.get(pool)!;
  chain.set({...existing, data: market.data});                       // no funded pages
  chain.delete(pageAddress(pool, PAGE));
  const position = creditPosition({market: pool, owner: OWNER, positionId: POSITION_ID, capacity: 0, creditBase: 1_000_000n, creditQuote: 1_000_000n});
  chain.set(position);
  void vault;
  return {chain, pool, magpi: new Magpi(chain.connection), target: {pool, owner: OWNER, positionId: POSITION_ID}};
}

test('a position with no bins can still be described, claimed, redeployed and exited', async () => {
  const {magpi, target, pool} = creditOnly();
  const {pool: snapshot, position} = await magpi.position(target);
  const summary = describePosition(snapshot, position!);
  assert.equal(summary.range, null); assert.deepEqual(summary.principalCredit, {baseAtoms: 1_000_000n, quoteAtoms: 1_000_000n});
  assert.deepEqual([summary.principal.baseAtoms, summary.principal.quoteAtoms, summary.rows], [1_000_000n, 1_000_000n, 0]);
  assert.equal((await strategies.evaluate(magpi, strategies.recentreOnDrift, target, {maxDriftBins: 1})).action, 'hold');
  const claim = await magpi.plan.settleFees(target);
  assert.deepEqual(names(claim.transactions[0].instructions), ['claim_swap_fee']);
  const exit = await magpi.plan.exit(target);
  assert.deepEqual(names(exit.transactions[0].instructions), ['remove_liquidity', 'claim_swap_fee', 'close_position']);
  assert.deepEqual(exit.preview.value.principal, {baseAtoms: 1_000_000n, quoteAtoms: 1_000_000n});
  // Its credit can be paid out, or put back into bins by a move that also creates exactly the storage it fills.
  const payout = await magpi.plan.withdraw({...target, principalCredit: true});
  assert.deepEqual([args(payout.transactions[0].instructions[0]).principal_credit_base, args(payout.transactions[0].instructions[0]).principal_credit_quote], [ALL, ALL]);
  await assert.rejects(magpi.plan.withdraw({...target, principalCredit: false}), /no liquidity to withdraw; use exit/);
  await assert.rejects(magpi.plan.recentre(target), /give a range/);
  const redeploy = await magpi.plan.recentre({...target, range: {below: 12, above: 12}});
  assert.deepEqual(names(redeploy.transactions[0].instructions), ['initialize_bin_page', 'resize_position_capacity', 'move_liquidity']);
  const move = args(redeploy.transactions[0].instructions[2]).args as Record<string, unknown>;
  assert.deepEqual([move.principal_credit_base, move.principal_credit_quote], [ALL, ALL]);
  assert.deepEqual(redeploy.preview.moved, {baseAtoms: 1_000_000n, quoteAtoms: 1_000_000n}); assert.equal(redeploy.preview.to!.binCount, 25);
  assert.deepEqual(redeploy.rent.newPages, [PAGE]); assert.ok(redeploy.warnings.some(w => w.code === 'newPages'));
  assert.ok(positionAddress(pool, OWNER, POSITION_ID).equals(redeploy.preview.position));
});

test('parked principal credit is redeployed by a recentre and offered by a withdrawal (recorded mainnet position)', async () => {
  const f = fixture('regime-adaptive-sol-usdc');
  const magpi = new Magpi(MemoryChain.fromFixture(f).connection), target = {pool: new PublicKey(f.pool), owner: new PublicKey(f.owner), positionId: BigInt(f.positionId)};
  const {position} = await magpi.position(target);
  const credit = position!.state.principalCredit;
  assert.ok(credit.quote > 0n && credit.base === 0n, 'the recording holds parked quote');
  const recentre = await magpi.plan.recentre(target);
  const move = args(recentre.transactions[0].instructions.at(-2) ?? recentre.transactions[0].instructions[0]);
  const request = (names(recentre.transactions[0].instructions).includes('move_liquidity') ? args(recentre.transactions[0].instructions.find(ix => ix.programId.equals(PROGRAM_ID) && decodeInstruction(ix.data).name === 'move_liquidity')!).args : move) as Record<string, unknown>;
  assert.equal(request.principal_credit_quote, ALL); assert.equal(request.principal_credit_base, 0n);
  // The parked quote now fills bids: more than the ask-only half of the range is in use.
  assert.ok(recentre.preview.moved.quoteAtoms > 0n); assert.ok(recentre.preview.to!.lowerBin < recentre.preview.activeBinAfter);
  const half = await magpi.plan.withdraw({...target, percent: 50});
  assert.equal(args(half.transactions[0].instructions.find(ix => ix.programId.equals(PROGRAM_ID))!).principal_credit_quote, 0n);
  assert.ok(half.warnings.some(w => w.code === 'creditLeft'));
  const all = await magpi.plan.withdraw(target);
  assert.equal(args(all.transactions[0].instructions.find(ix => ix.programId.equals(PROGRAM_ID))!).principal_credit_quote, ALL);
  // The example strategy keeps a stated width instead of shrinking with a one-sided position.
  const acted = await strategies.evaluate(magpi, strategies.recentreOnDrift, target, {maxDriftBins: 0, width: {below: 10, above: 10}});
  assert.equal(acted.action, 'act'); if (acted.action === 'act') assert.equal((acted.plan.preview as {requested: {binCount: number}}).requested.binCount, 21);
});

test('limits and prices given at plan time hold: rent cap, priority fee, paused pools, bad input', async () => {
  const {chain, pool, rent: synthetic} = poolWithPosition();
  const magpi = new Magpi(chain.connection), target = {pool, owner: OWNER, positionId: POSITION_ID};
  // The rent cap counts everything the plan pays, token accounts included.
  const stranger = new PublicKey(Buffer.alloc(32, 77)), open = {pool, owner: stranger, range: {below: 3, above: 3}, maxBaseAtoms: 4_000n, maxQuoteAtoms: 4_000n};
  const positionRent = synthetic(216 + 92 * 7);
  await assert.rejects(magpi.plan.openPosition({...open, maxRentLamports: positionRent}), /more than maxRentLamports/);
  assert.equal((await magpi.plan.openPosition({...open, maxRentLamports: positionRent + 2n * synthetic(165)})).rent.paidLamports, positionRent + 2n * synthetic(165));
  // A priority fee given when planning survives prepare.
  const blockhash = new PublicKey(Buffer.alloc(32, 42)).toBase58();
  Object.assign(chain, {simulateTransaction: async () => ({context: {slot: 1}, value: {err: null, logs: [], unitsConsumed: 50_000}}), getLatestBlockhash: async () => ({blockhash, lastValidBlockHeight: 9})});
  const priced = await magpi.plan.recentre({...target, microLamports: 5_000n});
  assert.equal(priced.microLamports, 5_000n);
  const ready = await magpi.prepare(priced);
  assert.equal(ready.plan.microLamports, 5_000n); assert.equal(ready.plan.transactions[0].wireBytes, priced.transactions[0].wireBytes);
  assert.equal(ready.plan.transactions[0].transaction.message.compiledInstructions.length, 3, 'limit, price and the move');
  // Bad input is refused by name, before anything is planned.
  await assert.rejects(magpi.plan.openPosition({...open, maxBaseAtoms: -1n}), /maxBaseAtoms must be a bigint/);
  await assert.rejects(magpi.plan.openPosition({...open, maxQuoteAtoms: 5 as unknown as bigint}), /maxQuoteAtoms must be a bigint/);
  await assert.rejects(magpi.plan.openPosition({...open, slippageBins: 1.5}), /slippageBins must be a whole number/);
  await assert.rejects(magpi.plan.recentre({...target, syncPoolPrice: true}), /give the centre/);
  await assert.rejects(magpi.plan.exit({...target, minBaseAtoms: -5n}), /minBaseAtoms must be a bigint/);
  // A paused pool says so.
  const account = chain.get(pool)!, paused = Buffer.from(account.data);
  paused[213] = 0;                                                      // deposits disabled
  chain.set({...account, data: paused});
  await assert.rejects(magpi.plan.openPosition({...open, owner: OWNER}), (e: unknown) => e instanceof MagpiPlanError && e.code === 'Paused');
  await assert.rejects(magpi.plan.deposit({...target, maxBaseAtoms: 1_000n, maxQuoteAtoms: 1_000n}), (e: unknown) => e instanceof MagpiPlanError && e.code === 'Paused');
  assert.equal((await magpi.plan.exit(target)).transactions.length, 1, 'leaving is never paused');
  paused[213] = 1; paused[212] = 0;                                     // swaps disabled
  chain.set({...account, data: paused});
  await assert.rejects(magpi.quote({pool, user: OWNER, sell: 'quote', amountInAtoms: 1_000n}), (e: unknown) => e instanceof MagpiPlanError && e.code === 'Paused');
});

test('token accounts: a bare funded address is created like a missing one; a sponsor never funds an account the owner gets back', async () => {
  const {chain, pool} = poolWithPosition();
  const magpi = new Magpi(chain.connection), target = {pool, owner: OWNER, positionId: POSITION_ID};
  const address = associatedTokenAddress(OWNER, BASE);
  chain.set({key: address, owner: SystemProgram.programId, data: Buffer.alloc(0), lamports: 890_880n, executable: false});
  const exit = await magpi.plan.exit(target);
  assert.deepEqual(names(exit.transactions[0].instructions), ['create_token_account', 'remove_liquidity', 'claim_swap_fee', 'close_position']);
  assert.equal(exit.rent.paidLamports, rent(165));

  // Recorded pool whose base token is wrapped SOL: a stranger buys it, sponsored by another wallet.
  const f = fixture('anchor-adaptive-raydium-cpmm'), recorded = MemoryChain.fromFixture(f);
  recorded.strict = null;
  const user = new PublicKey(Buffer.alloc(32, 91)), sponsor = new PublicKey(Buffer.alloc(32, 92));
  const swap = await new Magpi(recorded.connection).plan.swap({pool: new PublicKey(f.pool), user, payer: sponsor, sell: 'quote', amountInAtoms: 1_000_000n});
  const creates = swap.transactions[0].instructions.filter(ix => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM));
  assert.equal(creates.length, 2);
  // The wrapped-SOL account is closed to the user at the end, so the user funds it; the sponsor funds only the account that stays.
  assert.deepEqual(creates.map(ix => ix.keys[0].pubkey.toBase58()), [user.toBase58(), sponsor.toBase58()]);
  // Only the account that stays is rent; the temporary one comes back in the same transaction and is not counted.
  assert.equal(swap.rent.refundedLamports, 0n); assert.ok(swap.rent.paidLamports > 0n);
  const keptRent = (await new Magpi(recorded.connection).plan.swap({pool: new PublicKey(f.pool), user, payer: sponsor, sell: 'quote', amountInAtoms: 1_000_000n, unwrapSol: false})).rent.paidLamports;
  assert.equal(keptRent, swap.rent.paidLamports * 2n);
  // Forcing the account to stay puts its rent on the sponsor and refunds nothing.
  const kept = await new Magpi(recorded.connection).plan.swap({pool: new PublicKey(f.pool), user, payer: sponsor, sell: 'quote', amountInAtoms: 1_000_000n, unwrapSol: false});
  assert.deepEqual(kept.transactions[0].instructions.filter(ix => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM)).map(ix => ix.keys[0].pubkey.toBase58()), [sponsor.toBase58(), sponsor.toBase58()]);
  assert.equal(kept.rent.refundedLamports, 0n);
});

test('a deposit wraps only the SOL it takes, not its maximum', async () => {
  const f = fixture('regime-adaptive-sol-usdc'), chain = MemoryChain.fromFixture(f);
  chain.strict = null;
  const magpi = new Magpi(chain.connection), pool = new PublicKey(f.pool), owner = new PublicKey(f.owner);
  const snapshot = await magpi.pool(pool, {pages: 'none'});
  // Bids only (below the price) with a large SOL allowance: no SOL is needed, so none is wrapped.
  const bids = await magpi.plan.openPosition({pool, owner, range: {lowerBin: snapshot.state.active - 6, upperBin: snapshot.state.active - 1}, maxBaseAtoms: 5_000_000_000n, maxQuoteAtoms: 400_000n});
  assert.equal(bids.preview.deposit.baseAtoms, 0n);
  assert.ok(!bids.transactions[0].instructions.some(ix => ix.programId.equals(SystemProgram.programId)), 'no SOL transfer');
  assert.ok(bids.warnings.every(w => w.code !== 'walletBalanceShort'));
});

test('token account sizes: classic 165 bytes; Token-2022 adds the fixed-owner record and what the mint requires', () => {
  const mint = (owner: PublicKey, extensions: [number, number][]) => {
    const tlv = Buffer.concat(extensions.map(([type, length]) => { const b = Buffer.alloc(4 + length); b.writeUInt16LE(type, 0); b.writeUInt16LE(length, 2); return b; }));
    const data = extensions.length ? Buffer.concat([Buffer.alloc(165), Buffer.from([1]), tlv]) : Buffer.alloc(82);
    return {key: BASE, owner, data, lamports: 1n, executable: false};
  };
  assert.deepEqual([walletAccountBytes(mint(TOKEN_PROGRAM, [])), vaultAccountBytes(mint(TOKEN_PROGRAM, []))], [165, 165]);
  assert.deepEqual([walletAccountBytes(mint(TOKEN_2022_PROGRAM, [])), vaultAccountBytes(mint(TOKEN_2022_PROGRAM, []))], [170, 165]);
  // Transfer fee (type 1, 108 bytes on the mint) and a transfer hook (type 14, 64 bytes).
  const taxed = mint(TOKEN_2022_PROGRAM, [[1, 108], [14, 64]]);
  assert.deepEqual([walletAccountBytes(taxed), vaultAccountBytes(taxed)], [170 + 12 + 5, 165 + 12 + 5 + 1]);
  // Metadata pointer (type 18) asks nothing of token accounts.
  assert.deepEqual([walletAccountBytes(mint(TOKEN_2022_PROGRAM, [[18, 64]])), vaultAccountBytes(mint(TOKEN_2022_PROGRAM, [[18, 64]]))], [170, 165]);
});
