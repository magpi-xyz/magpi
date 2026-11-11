import test from 'node:test';
import assert from 'node:assert/strict';
import {ComputeBudgetProgram, PublicKey, type TransactionInstruction} from '@solana/web3.js';
import {PROGRAM_ID} from '../core/src/index.js';
import {decodeInstruction, pageAddress, positionAddress} from '../core/src/market.js';
import {Magpi, IncoherentReadError, binFromPrice, binPrice, decimalToRatio, toAtoms, fromAtoms, associatedTokenAddress, describePosition} from '../src/index.js';
import {readAccounts, fundedPages, swapPages, pagesOfBins, pageSpan, resolveRange, targetsFor, ASSOCIATED_TOKEN_PROGRAM, UNSET_BLOCKHASH} from './support/internal.js';
import {ACTIVE, BASE, MemoryChain, OWNER, PAGE, POSITION_ID, QUOTE, STEP, TIMESTAMP, poolWithPosition} from './support/chain.js';

const names = (instructions: TransactionInstruction[]) => instructions.map(ix =>
  ix.programId.equals(PROGRAM_ID) ? decodeInstruction(ix.data).name : ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM) ? 'create_token_account' : ix.programId.equals(ComputeBudgetProgram.programId) ? 'compute_budget' : 'other');
const args = (ix: TransactionInstruction) => decodeInstruction(ix.data).args as Record<string, unknown>;

test('coherent reads: one call up to 100 keys; larger reads must agree on the sentinel', async () => {
  const {chain, pool} = poolWithPosition();
  const one = await readAccounts(chain, [pool, new PublicKey(Buffer.alloc(32, 200))]);
  assert.equal(one.slot, 500); assert.ok(one.accounts[0]); assert.equal(one.accounts[1], null); assert.equal(chain.calls, 1);
  const many = Array.from({length: 150}, (_, i) => new PublicKey(Buffer.alloc(32, i + 1)));
  await assert.rejects(readAccounts(chain, many), /sentinel/);
  const mixed = [...many.slice(0, 120), pool, ...many.slice(120)];
  const read = await readAccounts(chain, mixed, {sentinel: pool});
  // Every answer lines up with its key across the two calls.
  assert.equal(read.accounts.length, 151); assert.ok(read.accounts[120]!.key.equals(pool));
  read.accounts.forEach((a, i) => { if (a) assert.ok(a.key.equals(mixed[i]), `answer ${i} belongs to key ${i}`); });
  assert.equal(read.accounts[130], null);
  // The pool changes between the two calls of every attempt: the read is refused, never stitched together.
  let flips = 0;
  chain.beforeRead = () => { const a = chain.get(pool)!; chain.set({...a, lamports: a.lamports + BigInt(++flips)}); };
  await assert.rejects(readAccounts(chain, many, {sentinel: pool, attempts: 3}), IncoherentReadError);
});

test('directory, pages and prices', async () => {
  const {chain, pool} = poolWithPosition();
  const funded = fundedPages(chain.get(pool)!.data);
  assert.deepEqual(funded, {base: [PAGE], quote: [PAGE], all: [PAGE]});
  assert.deepEqual(swapPages(funded, ACTIVE, true), [PAGE]); assert.deepEqual(swapPages(funded, ACTIVE + 512, true), []); assert.deepEqual(swapPages(funded, ACTIVE + 512, false), [PAGE]);
  assert.deepEqual(pagesOfBins([-1, 0, 255, 256, -257]), [-2, -1, 0, 1]); assert.deepEqual(pageSpan([-2, 1]), [-2, -1, 0, 1]);
  const loaded = await new Magpi(chain.connection).pool(pool);
  assert.equal(loaded.base.decimals, 9); assert.equal(loaded.quote.decimals, 6); assert.equal(loaded.timestamp, TIMESTAMP); assert.equal(loaded.slot, 500);
  assert.equal(loaded.rentForBytes(165), 2_039_280n); assert.equal(loaded.anchor, null); assert.equal(loaded.context.pages.length, 1);
  // Bin id -> human price -> the same bin id, in both orientations and all roundings.
  for (const id of [ACTIVE, ACTIVE + 37, ACTIVE - 400]) {
    const price = binPrice(loaded, id), inverse = binPrice(loaded, id, {inverse: true});
    assert.ok(Math.abs(price * inverse - 1) < 1e-9);
    // A bin's own displayed price names that bin under every rounding, in both orientations.
    for (const rounding of ['floor', 'ceil', 'nearest'] as const) { assert.equal(binFromPrice(loaded, price, rounding), id, rounding); assert.equal(binFromPrice(loaded, inverse, rounding, {inverse: true}), id, `inverse ${rounding}`); }
    const between = price * 1.0004; // 40% of the way to the next 10 bp bin
    assert.equal(binFromPrice(loaded, between, 'floor'), id); assert.equal(binFromPrice(loaded, between, 'ceil'), id + 1); assert.equal(binFromPrice(loaded, between, 'nearest'), id);
    assert.equal(binFromPrice(loaded, price * 1.0007, 'nearest'), id + 1);
    assert.equal(binFromPrice(loaded, 1 / between, 'nearest', {inverse: true}), id);
  }
  assert.deepEqual(decimalToRatio('152.40'), {numerator: 15240n, denominator: 100n}); assert.deepEqual(decimalToRatio(1.2e-5), {numerator: 12n, denominator: 1_000_000n});
  assert.throws(() => decimalToRatio('-1'), /positive decimal/); assert.throws(() => decimalToRatio('0'), /above zero/);
  assert.equal(toAtoms('1.5', 9), 1_500_000_000n); assert.equal(toAtoms(0, 6), 0n); assert.throws(() => toAtoms('0.0000001', 6), /decimal places/);
  assert.equal(fromAtoms(1_500_000_000n, 9), '1.5'); assert.equal(fromAtoms(21299n, 6), '0.021299'); assert.equal(fromAtoms(5n, 0), '5');
});

test('ranges and shapes resolve to explicit bins and weights', async () => {
  const {chain, pool} = poolWithPosition();
  const loaded = await new Magpi(chain.connection).pool(pool, {pages: 'none'});
  assert.deepEqual(resolveRange({below: 2, above: 1}, loaded.state), [ACTIVE - 2, ACTIVE - 1, ACTIVE, ACTIVE + 1]);
  assert.deepEqual(resolveRange({below: 1, above: 1, centre: 100}, loaded.state), [99, 100, 101]);
  assert.deepEqual(resolveRange({lowerBin: 5, upperBin: 7}, loaded.state), [5, 6, 7]); assert.deepEqual(resolveRange({bins: [9, 3, 3]}, loaded.state), [3, 9]);
  const low = binPrice(loaded, ACTIVE - 3), high = binPrice(loaded, ACTIVE + 3);
  // A price range rounds inward: only bins whose price lies inside it.
  assert.deepEqual(resolveRange({lowerPrice: low * 1.0001, upperPrice: high * 0.9999}, loaded.state, loaded), [ACTIVE - 2, ACTIVE - 1, ACTIVE, ACTIVE + 1, ACTIVE + 2]);
  // The prices the SDK displays for a range select exactly that range again.
  assert.deepEqual(resolveRange({lowerPrice: low, upperPrice: high}, loaded.state, loaded), [ACTIVE - 3, ACTIVE - 2, ACTIVE - 1, ACTIVE, ACTIVE + 1, ACTIVE + 2, ACTIVE + 3]);
  assert.throws(() => resolveRange({lowerPrice: high, upperPrice: low}, loaded.state, loaded), /lowerPrice is below upperPrice/);
  assert.deepEqual(resolveRange({lowerPrice: 1 / (high * 0.9999), upperPrice: 1 / (low * 1.0001), inverse: true}, loaded.state, loaded), [ACTIVE - 2, ACTIVE - 1, ACTIVE, ACTIVE + 1, ACTIVE + 2]);
  assert.throws(() => resolveRange({lowerBin: 0, upperBin: 5000}, loaded.state), /at most 2048/); assert.throws(() => resolveRange({lowerPrice: 1, upperPrice: 2}, loaded.state), /decimals/);
  const spot = targetsFor('spot', [1, 2, 3], 2); assert.deepEqual(spot.map(t => t.id), [1, 2, 3]); assert.ok(spot.every(t => t.weight === spot[0].weight));
  const curve = targetsFor('curve', [1, 2, 3, 4, 5], 3); assert.ok(curve[2].weight > curve[0].weight);
  const bidAsk = targetsFor('bidAsk', [1, 2, 3, 4, 5], 3); assert.ok(bidAsk[0].weight > bidAsk[2].weight);
  assert.throws(() => targetsFor([{id: 1, weight: 1}], [1, 2], 1), /exactly the bins/);
});

test('open: token accounts, exact storage and the deposit travel in one transaction', async () => {
  const {chain, pool, rent} = poolWithPosition();
  const magpi = new Magpi(chain.connection);
  const stranger = new PublicKey(Buffer.alloc(32, 77));
  // A wallet with no token accounts: both are created in the same transaction, and their rent is reported.
  const plan = await magpi.plan.openPosition({pool, owner: stranger, range: {below: 3, above: 3}, maxBaseAtoms: 4_000n, maxQuoteAtoms: 4_000n});
  assert.equal(plan.transactions.length, 1); assert.ok(plan.atomic); assert.ok(plan.transactions[0].wireBytes <= 1232);
  assert.deepEqual(names(plan.transactions[0].instructions), ['create_token_account', 'create_token_account', 'initialize_position', 'add_liquidity']);
  assert.equal(plan.preview.positionId, 0n); assert.ok(plan.preview.position.equals(positionAddress(pool, stranger, 0n)));
  assert.deepEqual([plan.preview.range!.lowerBin, plan.preview.range!.upperBin, plan.preview.range!.inRange], [ACTIVE - 3, ACTIVE + 3, true]);
  assert.equal(args(plan.transactions[0].instructions[2]).bin_capacity, 7n);
  // The page already has these bins: no page rent, only the position and the two token accounts.
  assert.equal(plan.rent.pageLamports, 0n); assert.deepEqual(plan.rent.newPages, []); assert.equal(plan.rent.paidLamports, rent(216 + 92 * 7) + 2n * rent(165));
  assert.deepEqual(plan.transactions[0].signers.map(k => k.toBase58()), [stranger.toBase58()]);
  assert.ok(plan.warnings.some(w => w.code === 'walletBalanceShort' && /holds 0 atoms/.test(w.message)));
  assert.equal(plan.transactions[0].transaction.message.recentBlockhash, UNSET_BLOCKHASH);
  // The owner already has position 1: the next free id is picked, and an explicit clash is refused.
  const own = await magpi.plan.openPosition({pool, owner: OWNER, range: {below: 1, above: 1}, maxBaseAtoms: 4_000n, maxQuoteAtoms: 4_000n});
  assert.equal(own.preview.positionId, 0n); assert.deepEqual(names(own.transactions[0].instructions), ['initialize_position', 'add_liquidity']); assert.deepEqual(own.warnings, []);
  await assert.rejects(magpi.plan.openPosition({pool, owner: OWNER, positionId: POSITION_ID, range: {below: 1, above: 1}, maxBaseAtoms: 1n, maxQuoteAtoms: 1n}), /already exists/);
  // A range reaching a page that does not exist creates it with exactly its bins and says the rent is gone for good.
  const far = await magpi.plan.openPosition({pool, owner: OWNER, range: {lowerBin: -2562, upperBin: -2558}, maxBaseAtoms: 0n, maxQuoteAtoms: 50_000n});
  assert.equal(names(far.transactions[0].instructions)[0], 'initialize_bin_page'); assert.equal(args(far.transactions[0].instructions[0]).bin_capacity, 2n);
  // Bins -2562 and -2561 are on the new page -11; -2560..-2558 take three new slots on the existing page -10.
  assert.deepEqual(names(far.transactions[0].instructions), ['initialize_bin_page', 'grow_bin_page_capacity', 'initialize_position', 'add_liquidity']);
  const farPages = rent(373 + 138 * 2) + 3n * 138n * 6960n;
  assert.deepEqual(far.rent.newPages, [-11]); assert.equal(far.rent.pageLamports, farPages); assert.ok(far.warnings.some(w => w.code === 'newPages'));
  const summary = far.describe() as {transactions: {instructions: {name: string}[]}[]; rent: {pageLamports: string}};
  assert.equal(summary.transactions[0].instructions[0].name, 'initialize_bin_page'); assert.equal(summary.rent.pageLamports, farPages.toString());
});

test('deposit, withdraw, fees and exit plan against the held bins without new storage', async () => {
  const {chain, pool, bins, rent} = poolWithPosition();
  const magpi = new Magpi(chain.connection), target = {pool, owner: OWNER, positionId: POSITION_ID};
  const deposit = await magpi.plan.deposit({...target, maxBaseAtoms: 500_000n, maxQuoteAtoms: 500_000n});
  assert.deepEqual(names(deposit.transactions[0].instructions), ['add_liquidity']); assert.equal(deposit.rent.paidLamports, 0n);
  assert.deepEqual([deposit.preview.range!.lowerBin, deposit.preview.range!.upperBin], [bins[0], bins[24]]);
  const withdraw = await magpi.plan.withdraw({...target, bins: bins.slice(0, 5), percent: 100});
  assert.deepEqual(names(withdraw.transactions[0].instructions), ['remove_liquidity', 'resize_position_capacity']);
  assert.equal(withdraw.rent.refundedLamports, 5n * 92n * 6960n); assert.equal(withdraw.preview.positionRowsAfter, 20); assert.ok(withdraw.preview.rows.every(r => r.allShares));
  const partial = await magpi.plan.withdraw({...target, percent: 12.5});
  assert.deepEqual(names(partial.transactions[0].instructions), ['remove_liquidity']); assert.equal(partial.preview.positionRowsAfter, 25); assert.ok(partial.preview.rows.every(r => !r.allShares));
  await assert.rejects(magpi.plan.withdraw({...target, percent: 0}), /percent/); await assert.rejects(magpi.plan.withdraw({...target, bins: [5]}), /does not hold bin 5/);
  const everything = await magpi.plan.withdraw(target);
  assert.ok(everything.warnings.some(w => w.code === 'withdrawsAll'));
  const claim = await magpi.plan.settleFees(target);
  assert.deepEqual(names(claim.transactions[0].instructions), ['claim_swap_fee']); assert.deepEqual(claim.preview.order, ['claim_swap_fee']);
  assert.ok(claim.warnings.some(w => w.code === 'nothingToSettle'), 'a claim that settles nothing says so');
  // The claim carries the page of the held bins, which the program needs to settle them.
  assert.ok(claim.transactions[0].instructions[0].keys.some(k => k.pubkey.equals(pageAddress(pool, PAGE)) && k.isWritable));
  const both = await magpi.plan.settleFees({...target, compound: true});
  assert.deepEqual(names(both.transactions[0].instructions), ['compound_fees', 'claim_swap_fee']); assert.equal(both.rent.paidLamports, 0n);
  await assert.rejects(magpi.plan.settleFees({...target, claim: false}), /Nothing to do/);
  // A one-sided claim into a wallet with no token accounts creates only the account it pays into.
  chain.delete(associatedTokenAddress(OWNER, BASE)); chain.delete(associatedTokenAddress(OWNER, QUOTE));
  const oneSided = await magpi.plan.settleFees({...target, claim: 'quote'});
  assert.deepEqual(names(oneSided.transactions[0].instructions), ['create_token_account', 'claim_swap_fee']); assert.equal(oneSided.rent.paidLamports, rent(165));
  assert.ok(oneSided.transactions[0].instructions[0].keys[1].pubkey.equals(associatedTokenAddress(OWNER, QUOTE)));
  chain.set(...poolWithPosition().chain.accounts.values());
  const exit = await magpi.plan.exit(target);
  assert.equal(exit.transactions.length, 1); assert.deepEqual(names(exit.transactions[0].instructions), ['remove_liquidity', 'claim_swap_fee', 'close_position']);
  assert.equal(exit.rent.refundedLamports, rent(216 + 92 * 25)); assert.deepEqual(exit.preview.value.principal, {baseAtoms: 1_000_000n, quoteAtoms: 1_000_000n});
  await assert.rejects(magpi.plan.exit({...target, positionId: 9n}), /does not exist/);
});

test('recentre is one token-free move that resizes storage to the new range', async () => {
  const {chain, pool, bins} = poolWithPosition();
  const magpi = new Magpi(chain.connection), target = {pool, owner: OWNER, positionId: POSITION_ID};
  const same = await magpi.plan.recentre(target);
  assert.deepEqual(names(same.transactions[0].instructions), ['move_liquidity']); assert.equal(same.rent.paidLamports, 0n); assert.equal(same.preview.parked.baseAtoms + same.preview.parked.quoteAtoms, 0n);
  assert.deepEqual([same.preview.to!.lowerBin, same.preview.to!.upperBin], [bins[0], bins[24]]);
  // No token account appears in a move: owner, pool, position, pages and the two fixed event accounts only.
  const move = same.transactions[0].instructions[0];
  assert.ok(!move.keys.some(k => k.pubkey.equals(associatedTokenAddress(OWNER, BASE)) || k.pubkey.equals(associatedTokenAddress(OWNER, QUOTE))));
  const narrow = await magpi.plan.recentre({...target, range: {below: 5, above: 5}, shape: 'curve'});
  assert.deepEqual(names(narrow.transactions[0].instructions), ['move_liquidity', 'resize_position_capacity']);
  assert.equal(narrow.preview.positionRows, 11); assert.equal(narrow.rent.refundedLamports, 14n * 92n * 6960n); assert.equal(narrow.preview.to!.binCount, 11);
  const wide = await magpi.plan.recentre({...target, range: {below: 20, above: 20}});
  assert.deepEqual(names(wide.transactions[0].instructions), ['grow_bin_page_capacity', 'resize_position_capacity', 'move_liquidity']);
  assert.equal(args(wide.transactions[0].instructions[0]).additional_slots, 16n); assert.equal(args(wide.transactions[0].instructions[1]).capacity_delta, 16n);
  // Centred by price: the bin nearest the price, in either orientation.
  const loaded = await magpi.pool(pool, {pages: 'none'});
  const shifted = await magpi.plan.recentre({...target, centre: {price: binPrice(loaded, ACTIVE + 4)}, range: {below: 2, above: 2}});
  assert.deepEqual([shifted.preview.requested!.lowerBin, shifted.preview.requested!.upperBin], [ACTIVE + 2, ACTIVE + 6]);
  // Synchronising the pool price across the position's own liquidity moves the active bin in the same instruction.
  const synced = await magpi.plan.recentre({...target, centre: {bin: ACTIVE + 4}, syncPoolPrice: true});
  assert.deepEqual(names(synced.transactions[0].instructions), ['move_liquidity']); assert.equal(synced.preview.activeBinBefore, ACTIVE); assert.equal(synced.preview.activeBinAfter, ACTIVE + 4);
  assert.deepEqual((args(synced.transactions[0].instructions[0]).args as {sync: unknown}).sync, {target_active_bin_id: BigInt(ACTIVE + 4)});
  assert.ok(synced.preview.to!.inRange);
});

test('position summary shows the price range, value and unclaimed fees', async () => {
  const {chain, pool, bins, rent} = poolWithPosition();
  const magpi = new Magpi(chain.connection);
  const {pool: snapshot, position} = await magpi.position({pool, owner: OWNER, positionId: POSITION_ID});
  const summary = describePosition(snapshot, position!);
  assert.deepEqual([summary.range!.lowerBin, summary.range!.upperBin, summary.range!.binCount, summary.range!.inRange], [bins[0], bins[24], 25, true]);
  assert.ok(summary.range!.lowerPrice < summary.range!.activePrice && summary.range!.activePrice < summary.range!.upperPrice);
  assert.deepEqual(summary.principal, {baseAtoms: 1_000_000n, quoteAtoms: 1_000_000n, base: '0.001', quote: '1'});
  assert.equal(summary.rows, 25); assert.equal(summary.capacity, 25); assert.equal(summary.rentLamports, rent(216 + 92 * 25));
  assert.ok(Math.abs(summary.valueInQuote - (0.001 * summary.range!.activePrice + 1)) < 1e-9);
  const missing = await magpi.position({pool, owner: OWNER, positionId: 5n});
  assert.equal(missing.position, null);
});

void STEP; void MemoryChain;
