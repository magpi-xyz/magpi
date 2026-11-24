/**
 * Record a live pool into a test fixture.
 *
 * Captures every account the SDK reads for a pool, a wallet and (optionally)
 * one of its positions, so tests can replay real chain bytes offline. It also
 * simulates one swap in each direction on chain and stores what the program
 * actually paid out: the independent truth the SDK's quote is tested against.
 * Read-only: nothing is signed or sent.
 *
 *   MAGPI_RPC_URL=... npx tsx tools/record-snapshot.ts <name> <pool> <owner> [positionId] [baseAtoms] [quoteAtoms]
 */
import {writeFileSync} from 'node:fs';
import {Connection, PublicKey, type AccountInfo} from '@solana/web3.js';
import {Magpi, type Plan, type SwapQuote} from '../src/index.js';
import {walletTokenAddresses} from '../src/client/intent.js';
import {tokenBalance} from '../src/client/tokens.js';

const [name, poolArg, ownerArg, positionArg = '', baseArg = '1000000', quoteArg = '1000000'] = process.argv.slice(2);
if (!name || !poolArg || !ownerArg || !process.env.MAGPI_RPC_URL) throw new Error('usage: MAGPI_RPC_URL=... record-snapshot.ts <name> <pool> <owner> [positionId] [baseAtoms] [quoteAtoms]');
const connection = new Connection(process.env.MAGPI_RPC_URL, 'confirmed');
const pool = new PublicKey(poolArg), owner = new PublicKey(ownerArg);

type Recorded = {owner: string; lamports: string; executable: boolean; data: string} | null;

async function capture() {
  const accounts: Record<string, Recorded> = {};
  const recording = new Proxy(connection, {
    get(target, property, receiver) {
      if (property !== 'getMultipleAccountsInfoAndContext') return Reflect.get(target, property, receiver);
      return async (keys: PublicKey[], commitment?: unknown) => {
        const response = await target.getMultipleAccountsInfoAndContext(keys, commitment as never);
        response.value.forEach((info: AccountInfo<Buffer> | null, i: number) => {
          accounts[keys[i].toBase58()] = info ? {owner: info.owner.toBase58(), lamports: String(info.lamports), executable: info.executable, data: Buffer.from(info.data).toString('base64')} : null;
        });
        return response;
      };
    },
  });
  const magpi = new Magpi(recording);
  const snapshot = await magpi.pool(pool);
  const wallet = walletTokenAddresses(snapshot, owner);
  const withWallet = await magpi.pool(pool, {extra: [wallet.base, wallet.quote]});
  const balances = {base: tokenBalance(withWallet.extras.get(wallet.base.toBase58()) ?? null), quote: tokenBalance(withWallet.extras.get(wallet.quote.toBase58()) ?? null)};

  // What the program pays for one swap each way, measured from the simulated token balances.
  const swaps: Record<string, unknown> = {};
  for (const sell of ['base', 'quote'] as const) {
    const amountInAtoms = BigInt(sell === 'base' ? baseArg : quoteArg);
    let plan: Plan<SwapQuote>;
    try { plan = await magpi.plan.swap({pool, user: owner, sell, amountInAtoms, slippageBps: 10_000}); }
    catch (error) { swaps[sell] = {amountInAtoms: amountInAtoms.toString(), planError: (error as Error).message}; continue; }
    const out = sell === 'base' ? wallet.quote : wallet.base;
    const simulated = await connection.simulateTransaction(plan.transactions[0].transaction, {sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', accounts: {encoding: 'base64', addresses: [out.toBase58()]}});
    const after = simulated.value.accounts?.[0];
    const received = simulated.value.err || !after ? null : Buffer.from(after.data[0], 'base64').readBigUInt64LE(64) - (sell === 'base' ? balances.quote : balances.base);
    swaps[sell] = {amountInAtoms: amountInAtoms.toString(), submittedAtoms: plan.preview.amountInAtoms.toString(), simulationError: simulated.value.err ?? null, receivedAtoms: received === null ? null : received.toString(), unitsConsumed: simulated.value.unitsConsumed ?? null};
  }
  if (positionArg !== '') {
    const positionId = BigInt(positionArg);
    await magpi.position({pool, owner, positionId});
    // Touch every account the liquidity planners read (token accounts, free position ids, neighbouring pages).
    await magpi.plan.openPosition({pool, owner, range: {below: 3, above: 3}, maxBaseAtoms: 1n, maxQuoteAtoms: 1n}).catch(() => undefined);
    await magpi.plan.exit({pool, owner, positionId}).catch(() => undefined);
  }
  // The pool must not have changed while this ran, or the recorded accounts and the simulations disagree.
  const again = await connection.getAccountInfo(pool, 'confirmed');
  const unchanged = again !== null && Buffer.from(again.data).toString('base64') === accounts[pool.toBase58()]?.data;
  return {unchanged, fixture: {name, recordedSlot: snapshot.slot, pool: pool.toBase58(), owner: owner.toBase58(), positionId: positionArg === '' ? null : positionArg, swaps, accounts}};
}

for (let attempt = 1; attempt <= 5; attempt++) {
  const {unchanged, fixture} = await capture();
  if (!unchanged) { console.error(`pool changed during capture (attempt ${attempt}); retrying`); continue; }
  const path = new URL(`../tests/fixtures/${name}.json`, import.meta.url);
  writeFileSync(path, JSON.stringify(fixture, null, 1) + '\n');
  console.log(`recorded ${Object.keys(fixture.accounts).length} accounts at slot ${fixture.recordedSlot} to tests/fixtures/${name}.json`, JSON.stringify(fixture.swaps));
  process.exit(0);
}
throw new Error('The pool kept changing; try again later');
