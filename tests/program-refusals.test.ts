/**
 * What the program refuses since its November 2026 audit fixes, refused here
 * before a transaction is built: a pool account in the earlier layout, a
 * Token-2022 mint whose decimals differ from the ones the pool recorded, more
 * transfer-hook extra accounts than the program resolves, and a PumpSwap
 * anchor whose fee rates total more than the program admits.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PublicKey, type AccountMeta, type Connection} from '@solana/web3.js';
import {PROGRAM_ID} from '../core/src/index.js';
import {marketAccountSize, vaultAddress} from '../core/src/market.js';
import {creditPosition} from '../core/tests/support/synthetic-market.js';
import {hookMetadataAddress} from '../core/src/token-hooks.js';
import {CreationError, Magpi, MagpiPlanError, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WRAPPED_SOL_MINT, anchorAddress, associatedTokenAddress, canonicalPair, decodeMarket, describePosition} from '../src/index.js';
import {MAX_HOOK_EXTRAS, PUMPSWAP_MAX_TOTAL_FEE_BPS} from '../src/client/errors.js';
import {BASE, BASE_DECIMALS, MemoryChain, OWNER, POSITION_ID, QUOTE, poolWithPosition} from './support/chain.js';

type Recorded = {owner: string; lamports: string; executable: boolean; data: string};
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const refused = (code: string, action: RegExp) => (error: unknown) => error instanceof MagpiPlanError && error.code === code && action.test(error.message);
const readonly = (pubkey: PublicKey): AccountMeta => ({pubkey, isSigner: false, isWritable: false});
const key = (byte: number) => new PublicKey(Buffer.alloc(32, byte));

/**
 * Where a pool account names its two token programs (base, then quote). They
 * are the last of the fields a pool had before it recorded decimals, and the
 * two decimals follow them directly.
 */
const programsAt = (data: Buffer) => Math.min(...[TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map(program => data.indexOf(program.toBuffer())).filter(at => at >= 0));

/**
 * Put one token of a pool under Token-2022: the program the pool records for
 * it, its mint, its vault and the owner's account. `hook` gives the mint an
 * active transfer hook.
 */
function underToken2022(chain: MemoryChain, pool: PublicKey, owner: PublicKey, side: 'base' | 'quote', hook?: PublicKey) {
  const market = chain.get(pool)!, data = Buffer.from(market.data);
  TOKEN_2022_PROGRAM.toBuffer().copy(data, programsAt(data) + (side === 'base' ? 0 : 32));
  chain.set({...market, data});
  const mint = new PublicKey(data.subarray(side === 'base' ? 8 : 40, side === 'base' ? 40 : 72));
  const mintAccount = chain.get(mint)!;
  // A mint with extensions is padded to a token account's length, marked as a mint, then lists them: here a transfer hook (type 14: authority, program).
  const extension = Buffer.alloc(4 + 64); extension.writeUInt16LE(14, 0); extension.writeUInt16LE(64, 2); hook?.toBuffer().copy(extension, 4 + 32);
  const mintData = hook ? Buffer.concat([mintAccount.data.subarray(0, 82), Buffer.alloc(165 - 82), Buffer.from([1]), extension]) : mintAccount.data;
  chain.set({...mintAccount, owner: TOKEN_2022_PROGRAM, data: mintData});
  const vault = chain.get(vaultAddress(pool, mint))!;
  chain.set({...vault, owner: TOKEN_2022_PROGRAM});
  const wallet = chain.get(associatedTokenAddress(owner, mint));
  if (wallet) chain.set({...wallet, key: associatedTokenAddress(owner, mint, TOKEN_2022_PROGRAM), owner: TOKEN_2022_PROGRAM});
  return mint;
}
/** The mint as it reads after being closed and created again with other decimals. */
function redenominate(chain: MemoryChain, mint: PublicKey, decimals: number) {
  const account = chain.get(mint)!, data = Buffer.from(account.data);
  data[44] = decimals;
  chain.set({...account, data});
}
/** The synthetic pool, with the decimals its mints have recorded in it as the program does at creation. */
function recordedPool() {
  const made = poolWithPosition(), market = made.chain.get(made.pool)!, data = Buffer.from(market.data);
  const decimals = programsAt(data) + 64;
  data[decimals] = made.chain.get(BASE)!.data[44]; data[decimals + 1] = made.chain.get(QUOTE)!.data[44];
  made.chain.set({...market, data});
  return made;
}

test('a pool records the decimals of both mints, and its account has the size the generated core states', async () => {
  for (const name of ['anchor-adaptive-raydium-cpmm', 'regime-adaptive-sol-usdc']) {
    const f = fixture(name), pool = await new Magpi(MemoryChain.fromFixture(f).connection).pool(new PublicKey(f.pool));
    assert.deepEqual([pool.state.baseDecimals, pool.state.quoteDecimals], [pool.base.decimals, pool.quote.decimals], name);
    assert.equal(pool.account.data.length, marketAccountSize(pool.state.policy, pool.state.minimum), name);
  }
});

test('a pool account in the earlier layout is skipped by a listing and refused by a read, never misread', async () => {
  // The three abandoned pools, next to a pool in the current layout.
  const before = fixture('pools-before-upgrade') as {accounts: Record<string, Recorded>};
  const current = fixture('regime-adaptive-sol-usdc');
  const listed = [...Object.entries(before.accounts), [current.pool, current.accounts[current.pool]] as const]
    .map(([address, a]) => ({pubkey: new PublicKey(address), account: {owner: new PublicKey(a.owner), data: Buffer.from(a.data, 'base64'), lamports: Number(a.lamports), executable: a.executable}}));
  assert.equal(listed.length, 4);
  assert.equal(new Set(listed.map(pool => pool.pubkey.toBase58())).size, listed.length);
  const connection = {getProgramAccounts: async () => listed} as unknown as Connection;
  const pools = await new Magpi(connection).findPools(WRAPPED_SOL_MINT, new PublicKey(decodeMarket({key: new PublicKey(current.pool), owner: PROGRAM_ID, data: Buffer.from(current.accounts[current.pool].data, 'base64')}).quoteMint));
  assert.deepEqual(pools.map(p => p.address.toBase58()), [current.pool]);
  assert.equal(pools[0].state.quoteDecimals, 6);
  for (const [address, a] of Object.entries(before.accounts)) {
    const data = Buffer.from(a.data, 'base64');
    const chain = new MemoryChain().set({key: new PublicKey(address), owner: new PublicKey(a.owner), data, lamports: BigInt(a.lamports), executable: false});
    await assert.rejects(new Magpi(chain.connection).pool(new PublicKey(address)), /Invalid market/);
  }
});

test('owner position discovery leaves out orphaned positions pointing at retired markets', async () => {
  const retired = Object.keys(fixture('pools-before-upgrade').accounts).map(address => new PublicKey(address));
  const current = new PublicKey(fixture('regime-adaptive-sol-usdc').pool);
  const found = [...retired, current].map(market => {
    const {key, ...account} = creditPosition({market, owner: OWNER, positionId: 1n, capacity: 0});
    return {pubkey: key, account};
  });
  const api = new Magpi({getProgramAccounts: async () => found} as unknown as Connection);
  assert.deepEqual((await api.findPositions({owner: OWNER})).map(position => position.pool.toBase58()), [current.toBase58()]);
  for (const pool of retired) assert.deepEqual(await api.findPositions({owner: OWNER, pool}), []);
});

test('a Token-2022 mint whose decimals differ from the pool record stops every flow, with the reason', async () => {
  const build = (decimals: number) => {
    const {chain, pool} = recordedPool();
    const mint = underToken2022(chain, pool, OWNER, 'base');
    redenominate(chain, mint, decimals);
    return {magpi: new Magpi(chain.connection), target: {pool, owner: OWNER, positionId: POSITION_ID}, tokenContext: [readonly(BASE), readonly(QUOTE)]};
  };
  const flows = ({magpi, target, tokenContext}: ReturnType<typeof build>) => ({
    'Opening the position': () => magpi.plan.openPosition({pool: target.pool, owner: OWNER, positionId: 2n, range: {below: 2, above: 2}, maxBaseAtoms: 10_000n, maxQuoteAtoms: 10_000n, tokenContext}),
    'The deposit': () => magpi.plan.deposit({...target, maxBaseAtoms: 10_000n, maxQuoteAtoms: 10_000n, tokenContext}),
    'The withdrawal': () => magpi.plan.withdraw({...target, percent: 50, tokenContext}),
    'Settling fees': () => magpi.plan.settleFees({...target, tokenContext}),
    'The exit': () => magpi.plan.exit({...target, tokenContext}),
    'The move': () => magpi.plan.recentre(target),
  });
  // With the recorded decimals every flow plans.
  for (const [action, plan] of Object.entries(flows(build(BASE_DECIMALS)))) assert.equal((await plan()).transactions.length, 1, action);
  const changed = build(BASE_DECIMALS - 1);
  for (const [action, plan] of Object.entries(flows(changed))) await assert.rejects(plan(), refused('MintDecimals', new RegExp(`^${action} would fail: MintDecimals\\. A Token-2022 mint of this pool now has other decimals`)), action);
  // The pool itself still reads, and shows which token changed. Valuing a position in it gives the same reason.
  const {pool, position} = await changed.magpi.position(changed.target);
  assert.throws(() => describePosition(pool, position!), refused('MintDecimals', /^Valuing the position would fail/));
  assert.deepEqual([pool.state.baseDecimals, pool.base.decimals, pool.state.quoteDecimals === pool.quote.decimals], [BASE_DECIMALS, BASE_DECIMALS - 1, true]);
  // A pair of classic mints is not checked, as in the program: the synthetic pool of the other tests records no decimals at all.
  const classic = poolWithPosition();
  assert.equal((await new Magpi(classic.chain.connection).plan.exit({pool: classic.pool, owner: OWNER, positionId: POSITION_ID})).transactions.length, 1);
});

test('a swap is refused when a Token-2022 mint changed decimals, and quotes when it did not', async () => {
  const build = (change: boolean) => {
    const f = fixture('regime-adaptive-sol-usdc'), chain = MemoryChain.fromFixture(f);
    chain.strict = null;
    const pool = new PublicKey(f.pool), owner = new PublicKey(f.owner);
    const mint = underToken2022(chain, pool, owner, 'quote');
    if (change) redenominate(chain, mint, chain.get(mint)!.data[44] + 1);
    return {magpi: new Magpi(chain.connection), swap: {pool, user: owner, sell: 'quote' as const, amountInAtoms: BigInt(f.swaps.quote.amountInAtoms)}, recorded: f.swaps.quote.receivedAtoms as string};
  };
  const same = build(false);
  assert.equal((await same.magpi.quote(same.swap)).amountOutAtoms.toString(), same.recorded);
  assert.equal((await same.magpi.plan.swap(same.swap)).transactions.length, 1);
  const changed = build(true);
  await assert.rejects(changed.magpi.quote(changed.swap), refused('MintDecimals', /^The swap would fail: MintDecimals/));
  await assert.rejects(changed.magpi.plan.swap(changed.swap), refused('MintDecimals', /^The swap would fail: MintDecimals/));
});

test('more transfer-hook extra accounts than the program resolves are refused, counted across both tokens', async () => {
  const baseHook = key(61), quoteHook = key(62);
  const extras = (count: number, from: number) => Array.from({length: count}, (_, i) => readonly(key(from + i)));
  const section = (mint: PublicKey, hook: PublicKey, count: number, from: number) => [readonly(hook), readonly(hookMetadataAddress(mint, hook)), ...extras(count, from)];

  // Liquidity flows take the two mints, then each token's section.
  const {chain, pool} = recordedPool();
  underToken2022(chain, pool, OWNER, 'base', baseHook); underToken2022(chain, pool, OWNER, 'quote', quoteHook);
  const magpi = new Magpi(chain.connection), target = {pool, owner: OWNER, positionId: POSITION_ID};
  const context = (base: number | null, quote: number | null) => {
    if (base !== null) {
      const data = Buffer.alloc(16 + base * 35);
      createHash('sha256').update('spl-transfer-hook-interface:execute').digest().copy(data, 0, 0, 8);
      data.writeUInt32LE(4 + base * 35, 8);
      data.writeUInt32LE(base, 12);
      chain.set({key: hookMetadataAddress(BASE, baseHook), owner: baseHook, data, lamports: 1n, executable: false});
    }
    return [readonly(BASE), readonly(QUOTE), ...(base === null ? [] : section(BASE, baseHook, base, 100)), ...(quote === null ? [] : section(QUOTE, quoteHook, quote, 150))];
  };
  const half = MAX_HOOK_EXTRAS / 2;
  for (const [base, quote] of [[MAX_HOOK_EXTRAS, 0], [0, MAX_HOOK_EXTRAS], [half, half], [MAX_HOOK_EXTRAS, null], [null, MAX_HOOK_EXTRAS]] as const) {
    // At the limit the plan is built (that many accounts can take more than one packet).
    assert.equal((await magpi.plan.exit({...target, tokenContext: context(base, quote)})).action, 'exit', `${base} + ${quote} extra accounts`);
  }
  for (const [base, quote] of [[MAX_HOOK_EXTRAS + 1, 0], [0, MAX_HOOK_EXTRAS + 1], [half, half + 1], [MAX_HOOK_EXTRAS + 1, null], [null, MAX_HOOK_EXTRAS + 1]] as const) {
    await assert.rejects(magpi.plan.exit({...target, tokenContext: context(base, quote)}), refused('HookAccounts', new RegExp(`^The exit would fail: HookAccounts\\. .* more than ${MAX_HOOK_EXTRAS} extra accounts`)), `${base} + ${quote} extra accounts`);
  }
  await assert.rejects(magpi.plan.withdraw({...target, percent: 50, tokenContext: context(half, half + 1)}), refused('HookAccounts', /^The withdrawal would fail/));
  await assert.rejects(magpi.plan.settleFees({...target, tokenContext: context(half, half + 1)}), refused('HookAccounts', /^Settling fees would fail/));
  await assert.rejects(magpi.plan.deposit({...target, maxBaseAtoms: 10_000n, maxQuoteAtoms: 10_000n, tokenContext: context(half, half + 1)}), refused('HookAccounts', /^The deposit would fail/));
  await assert.rejects(magpi.plan.openPosition({pool, owner: OWNER, positionId: 2n, range: {below: 2, above: 2}, maxBaseAtoms: 10_000n, maxQuoteAtoms: 10_000n, tokenContext: context(half, half + 1)}), refused('HookAccounts', /^Opening the position would fail/));

  // Hook lists can legitimately contain the other hook's program and validation PDA.
  const repeatedKeys = context(MAX_HOOK_EXTRAS + 1, null);
  repeatedKeys.splice(4, 2, readonly(quoteHook), readonly(hookMetadataAddress(QUOTE, quoteHook)));
  await assert.rejects(magpi.plan.exit({...target, tokenContext: repeatedKeys}), refused('HookAccounts', /^The exit would fail/));

  // A swap takes the sections alone.
  const f = fixture('regime-adaptive-sol-usdc'), recorded = MemoryChain.fromFixture(f);
  recorded.strict = null;
  const swapPool = new PublicKey(f.pool), user = new PublicKey(f.owner);
  const mint = underToken2022(recorded, swapPool, user, 'quote', quoteHook);
  const swap = {pool: swapPool, user, sell: 'quote' as const, amountInAtoms: BigInt(f.swaps.quote.amountInAtoms)};
  const atLimit = await new Magpi(recorded.connection).plan.swap({...swap, hookAccounts: section(mint, quoteHook, MAX_HOOK_EXTRAS, 100)});
  assert.equal(atLimit.action, 'swap');
  await assert.rejects(new Magpi(recorded.connection).plan.swap({...swap, hookAccounts: section(mint, quoteHook, MAX_HOOK_EXTRAS + 1, 100)}), refused('HookAccounts', /^The swap would fail: HookAccounts/));
});

test('an Anchor Adaptive pool is not created on a PumpSwap anchor whose fee rates total more than the program admits', async () => {
  // A PumpSwap pool as recorded on mainnet, and the anchor record of its pair as the program writes it.
  const source = fixture('pumpswap-anchor-source') as {mint: string; accounts: Record<string, Recorded>};
  const sysvars = fixture('regime-adaptive-sol-usdc').accounts as Record<string, Recorded>;
  const keys = Object.keys(source.accounts), mint = new PublicKey(source.mint), [base, quote] = canonicalPair(mint, WRAPPED_SOL_MINT);
  const record = Buffer.alloc(165), address = anchorAddress(base, quote);
  createHash('sha256').update('account:Anchor').digest().copy(record, 0, 0, 8);
  // Pair, source pool, lock witness (the LP mint), least locked amounts, revision 1, PumpSwap template, enabled, bump.
  for (const [at, value] of [[8, base], [40, quote], [72, new PublicKey(keys[0])], [104, new PublicKey(keys[6])]] as const) value.toBuffer().copy(record, at);
  record.writeBigUInt64LE(1n, 136); record.writeBigUInt64LE(1n, 144); record.writeBigUInt64LE(1n, 152); record[160] = 2; record[161] = 1;
  record[162] = PublicKey.findProgramAddressSync([Buffer.from('magpi-anchor-v1'), base.toBuffer(), quote.toBuffer()], PROGRAM_ID)[1];

  const create = (creatorFeeBps: bigint) => {
    const chain = new MemoryChain().set({key: address, owner: PROGRAM_ID, data: record, lamports: 1n, executable: false});
    for (const [k, a] of [...Object.entries(source.accounts), ...Object.entries(sysvars).filter(([, a]) => a?.owner.startsWith('Sysvar')), [WRAPPED_SOL_MINT.toBase58(), sysvars[WRAPPED_SOL_MINT.toBase58()]] as const]) {
      chain.set({key: new PublicKey(k), owner: new PublicKey(a.owner), data: Buffer.from(a.data, 'base64'), lamports: BigInt(a.lamports), executable: false});
    }
    // The pool's own creator fee rate, which PumpSwap adds to its liquidity-provider and protocol rates.
    chain.get(new PublicKey(keys[0]))!.data.writeBigUInt64LE(creatorFeeBps, 261);
    return new Magpi(chain.connection).plan.createPool({creator: key(7), mintA: mint, mintB: WRAPPED_SOL_MINT, binStepBps: 10, minFeeRatePpb: 400_000_000, feePolicy: {kind: 'anchorAdaptive', maxFeeRatePpb: 990_000_000, edgeBps: 1}, initialActiveBinId: 0});
  };
  // The recorded pool charges 25 bps besides the creator fee.
  const others = 25n, limit = BigInt(PUMPSWAP_MAX_TOTAL_FEE_BPS);
  assert.equal((await create(0n)).transactions.length, 1);
  assert.equal((await create(limit - others)).transactions.length, 1, 'a total at the limit is admitted');
  await assert.rejects(create(limit - others + 1n), (error: unknown) => error instanceof CreationError && error.code === 'anchor', 'one basis point above the limit is refused');
});
