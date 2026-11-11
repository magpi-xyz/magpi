import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey, SYSVAR_CLOCK_PUBKEY, type TransactionInstruction} from '@solana/web3.js';
import {PROGRAM_ID} from '../core/src/index.js';
import {decodeInstruction, marketAddress, regimeAdaptivePreset} from '../core/src/market.js';
import {Magpi, MagpiSimulationError, anchorAddress, binPrice} from '../src/index.js';
import {ANCHOR_VENUES, computeLimitFor, resolveAnchor, MAX_COMPUTE_UNITS, UNSET_BLOCKHASH, toJson} from './support/internal.js';
import {ACTIVE, BASE, MemoryChain, OWNER, POSITION_ID, QUOTE, SYSTEM, poolWithPosition} from './support/chain.js';

const magpiNames = (instructions: TransactionInstruction[]) => instructions.filter(ix => ix.programId.equals(PROGRAM_ID)).map(ix => decodeInstruction(ix.data).name);

test('create pool: the pool, its page, the position and the first deposit are one transaction at the stated price', async () => {
  const {chain} = poolWithPosition();
  const magpi = new Magpi(chain.connection);
  const feePolicy = regimeAdaptivePreset(25);
  // "0.09 QUOTE per BASE": the pool orders the pair itself, so the price is given per named mint.
  const plan = await magpi.plan.createPool({
    creator: OWNER, mintA: QUOTE, mintB: BASE, binStepBps: 25, minFeeRatePpb: 1_000_000, feePolicy, initialPrice: {of: BASE, price: '0.09'},
    deposit: {range: {below: 3, above: 3}, maxBaseAtoms: 400_000n, maxQuoteAtoms: 300_000n},
  });
  assert.ok(plan.preview.pool.equals(marketAddress(BASE, QUOTE, 25, 1_000_000, feePolicy)));
  assert.ok(plan.preview.baseMint.equals(BASE)); assert.ok(plan.preview.quoteMint.equals(QUOTE));
  assert.equal(plan.transactions.length, 1); assert.ok(plan.transactions[0].wireBytes <= 1232);
  assert.deepEqual(magpiNames(plan.transactions[0].instructions), ['initialize_pool', 'initialize_bin_page', 'initialize_position', 'add_liquidity']);
  assert.ok(Math.abs(plan.preview.initialPrice / 0.09 - 1) < 0.0013, 'within half a 25 bp bin of the asked price');
  // Amounts are per base and quote, whatever order the mints were given in (here the quote mint came first).
  const deposit = plan.transactions[0].instructions.map(ix => { try { return decodeInstruction(ix.data); } catch { return null; } }).find(d => d?.name === 'add_liquidity')!;
  const caps = (deposit.args as {args: {max_base_amount: bigint; max_quote_amount: bigint}}).args;
  assert.deepEqual([caps.max_base_amount, caps.max_quote_amount], [400_000n, 300_000n]);
  // The same price stated from the other side lands on the same bin.
  const inverse = await magpi.plan.createPool({creator: OWNER, mintA: BASE, mintB: QUOTE, binStepBps: 25, minFeeRatePpb: 1_000_000, feePolicy, initialPrice: {of: QUOTE, price: 1 / 0.09}});
  assert.equal(inverse.preview.initialActiveBinId, plan.preview.initialActiveBinId);
  assert.deepEqual(magpiNames(inverse.transactions[0].instructions), ['initialize_pool']); assert.equal(inverse.preview.range, null);
  assert.equal(plan.preview.range!.binCount, 7); assert.ok(plan.preview.range!.inRange); assert.equal(plan.rent.newPages.length, 1);
  assert.ok(plan.rent.paidLamports > plan.rent.pageLamports && plan.rent.pageLamports > 0n); assert.ok(plan.warnings.some(w => w.code === 'newPages'));
  await assert.rejects(magpi.plan.createPool({creator: OWNER, mintA: BASE, mintB: QUOTE, binStepBps: 25, minFeeRatePpb: 1_000_000, feePolicy}), /exactly one of initialPrice/);
  await assert.rejects(magpi.plan.createPool({creator: OWNER, mintA: BASE, mintB: BASE, binStepBps: 25, minFeeRatePpb: 1_000_000, feePolicy, initialActiveBinId: 0}), /two different mints/);
  // An Anchor Adaptive pool on a pair with no admitted anchor needs the anchor accounts and proofs from the caller.
  await assert.rejects(magpi.plan.createPool({creator: OWNER, mintA: BASE, mintB: QUOTE, binStepBps: 25, minFeeRatePpb: 1_000_000, feePolicy: {kind: 'anchorAdaptive', maxFeeRatePpb: 990_000_000, edgeBps: 1}, initialActiveBinId: 0}), /no admitted anchor yet/);
});

test('sync: moves the active bin with the indexed pages of the path, and nothing else', async () => {
  const {chain, pool} = poolWithPosition();
  const magpi = new Magpi(chain.connection);
  const plan = await magpi.plan.syncActiveBin({pool, payer: OWNER, target: {bin: ACTIVE + 300}});
  assert.deepEqual(magpiNames(plan.transactions[0].instructions), ['sync_active_bin']);
  assert.deepEqual(decodeInstruction(plan.transactions[0].instructions[0].data).args, {target_active_bin_id: BigInt(ACTIVE + 300), expected_active_bin_id: BigInt(ACTIVE)});
  assert.equal(plan.preview.activeBinAfter, ACTIVE + 300); assert.ok(plan.preview.priceAfter > plan.preview.priceBefore);
  const loaded = await magpi.pool(pool, {pages: 'none'});
  const byPrice = await magpi.plan.syncActiveBin({pool, payer: OWNER, target: {price: binPrice(loaded, ACTIVE - 7)}});
  assert.equal(byPrice.preview.activeBinAfter, ACTIVE - 7);
  await assert.rejects(magpi.plan.syncActiveBin({pool, payer: OWNER, target: {bin: ACTIVE}}), /already/);
});

test('anchor lookup: the record names the external pool; the other accounts follow from that pool per venue', async () => {
  const record = (template: number, source: PublicKey, witness: PublicKey, enabled = 1) => {
    const data = Buffer.alloc(165);
    createHash('sha256').update('account:Anchor').digest().copy(data, 0, 0, 8);
    BASE.toBuffer().copy(data, 8); QUOTE.toBuffer().copy(data, 40); source.toBuffer().copy(data, 72); witness.toBuffer().copy(data, 104);
    data.writeBigUInt64LE(3n, 152); data[160] = template; data[161] = enabled;
    return {key: anchorAddress(BASE, QUOTE), owner: PROGRAM_ID, data, lamports: 1n, executable: false};
  };
  const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
  const sourcePool = (venue: keyof typeof ANCHOR_VENUES, bytes: number, fields: Record<number, PublicKey>) => {
    const data = Buffer.alloc(bytes);
    for (const [offset, value] of Object.entries(fields)) value.toBuffer().copy(data, Number(offset));
    return {key: key(100), owner: ANCHOR_VENUES[venue].program, data, lamports: 1n, executable: false};
  };
  assert.equal(await resolveAnchor(new MemoryChain(), BASE, QUOTE), null);
  const cpmm = await resolveAnchor(new MemoryChain().set(record(4, key(100), key(101)), sourcePool('raydium-cpmm', 637, {8: key(11), 72: key(12), 104: key(13), 168: key(14), 200: key(15)})), QUOTE, BASE);
  assert.deepEqual(cpmm!.keys.map(k => k.toBase58()), [anchorAddress(BASE, QUOTE), key(100), key(12), key(13), key(11), key(14), key(15), key(101)].map(k => k.toBase58()));
  assert.equal(cpmm!.venue, 'raydium-cpmm'); assert.equal(cpmm!.revision, 3n); assert.ok(cpmm!.enabled);
  const damm = await resolveAnchor(new MemoryChain().set(record(3, key(100), key(100)), sourcePool('meteora-damm-v2', 1112, {168: key(21), 200: key(22), 232: key(23), 264: key(24)})), BASE, QUOTE);
  assert.deepEqual(damm!.keys.map(k => k.toBase58()), [anchorAddress(BASE, QUOTE), key(100), key(23), key(24), key(21), key(22), SYSVAR_CLOCK_PUBKEY, key(100)].map(k => k.toBase58()));
  const pump = await resolveAnchor(new MemoryChain().set(record(2, key(100), key(31)), sourcePool('pumpswap', 301, {43: key(32), 139: key(33), 171: key(34)})), BASE, QUOTE);
  assert.deepEqual([pump!.keys[2], pump!.keys[3], pump!.keys[6], pump!.keys[7]].map(k => k.toBase58()), [key(33), key(34), key(32), key(31)].map(k => k.toBase58()));
  assert.equal(pump!.keys.length, 8);
  // Fail closed: a pool the venue program does not own, an unknown template, a record for another pair.
  await assert.rejects(resolveAnchor(new MemoryChain().set(record(4, key(100), key(101)), {...sourcePool('pumpswap', 637, {}), key: key(100)}), BASE, QUOTE), /not owned by the raydium-cpmm program/);
  await assert.rejects(resolveAnchor(new MemoryChain().set(record(9, key(100), key(101))), BASE, QUOTE), /template 9/);
  await assert.rejects(resolveAnchor(new MemoryChain().set({...record(4, key(100), key(101)), owner: SYSTEM}), BASE, QUOTE), /Invalid anchor record/);
});

test('prepare: simulate, then a fresh blockhash and a compute limit sized from what the simulation used', async () => {
  const {chain, pool} = poolWithPosition();
  const blockhash = new PublicKey(Buffer.alloc(32, 42)).toBase58();
  let outcome: {err: unknown; logs: string[]; unitsConsumed: number} = {err: null, logs: [], unitsConsumed: 64_900};
  const connection = Object.assign(chain, {
    simulateTransaction: async () => ({context: {slot: 501}, value: outcome}),
    getLatestBlockhash: async () => ({blockhash, lastValidBlockHeight: 1234}),
  });
  const magpi = new Magpi(connection.connection);
  const plan = await magpi.plan.recentre({pool, owner: OWNER, positionId: POSITION_ID});
  assert.equal(plan.transactions[0].computeUnitLimit, MAX_COMPUTE_UNITS); assert.equal(plan.transactions[0].transaction.message.recentBlockhash, UNSET_BLOCKHASH);
  const ready = await magpi.prepare(plan, {microLamports: 5_000n});
  assert.equal(ready.plan.transactions[0].computeUnitLimit, computeLimitFor(64_900)); assert.equal(computeLimitFor(64_900), 104_370); assert.equal(computeLimitFor(2_000_000), MAX_COMPUTE_UNITS);
  assert.equal(ready.plan.transactions[0].transaction.message.recentBlockhash, blockhash); assert.equal(ready.lastValidBlockHeight, 1234);
  assert.ok(ready.plan.transactions[0].wireBytes > plan.transactions[0].wireBytes, 'the priority price adds its instruction');
  const described = ready.plan.describe() as {transactions: {computeUnitLimit: number; instructions: {name: string}[]}[]};
  assert.equal(described.transactions[0].computeUnitLimit, 104_370); assert.equal(described.transactions[0].instructions[0].name, 'move_liquidity');
  // A failing simulation stops here, with the program's error named and a next step.
  outcome = {err: {InstructionError: [1, {Custom: 6013}]}, logs: [`Program ${PROGRAM_ID.toBase58()} invoke [1]`, 'Program log: AnchorError occurred. Error Code: Inventory. Error Number: 6013.', `Program ${PROGRAM_ID.toBase58()} failed: custom program error: 0x177d`], unitsConsumed: 9_000};
  await assert.rejects(magpi.prepare(plan), (error: unknown) => error instanceof MagpiSimulationError && error.diagnostic.automaticRetry === false);
  const simulation = await magpi.simulate(plan);
  assert.equal(simulation.ok, false); assert.ok(simulation.diagnostic);
  assert.deepEqual(toJson({a: 1n, b: OWNER, c: 1.5, d: undefined, e: [Buffer.from([1])]}), {a: '1', b: OWNER.toBase58(), c: 1.5, e: [{encoding: 'base64', bytes: 'AQ=='}]});
  assert.throws(() => toJson(Number.NaN), /non-finite/);
});
