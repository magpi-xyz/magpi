/**
 * Re-record `tests/fixtures/*.json` from a local validator that runs a given
 * program binary (private tooling; not part of a published snapshot).
 *
 *   npx tsx maintainers/record-local-fixtures.ts --program <magpi_program.so> --validator <solana-test-validator>
 *
 * Use it when the pool layout changes before the new program is on mainnet,
 * so there is no live pool to record. Once it is live, record real pools with
 * `tools/record-snapshot.ts` instead.
 *
 * What it does:
 *   1. Starts a throwaway validator on 127.0.0.1 with the binary at the Magpi
 *      program id. The accounts Magpi only reads (the mints, the external
 *      anchor pool, the pair's anchor record) are taken from the existing
 *      fixtures, which are public chain data.
 *   2. With a key generated for this run, creates the two pools the fixtures
 *      describe through the SDK's own planners, trades on them and parks the
 *      Regime position's quote, so the recorded state matches what the tests
 *      expect.
 *   3. Runs `tools/record-snapshot.ts` against the local validator. The
 *      recorded payouts are therefore what this binary pays.
 *
 * It refuses to start when the RPC, websocket, faucet or gossip port it uses
 * is taken, and stops only the validator it started.
 */
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Connection, Keypair, PublicKey} from '@solana/web3.js';
import {PROGRAM_ID} from '../core/src/index.js';
import {Magpi, TOKEN_PROGRAM, associatedTokenAddress, type Plan} from '../src/index.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
const program = args.get('--program'), validator = args.get('--validator');
if (!program || !validator) throw new Error('usage: record-local-fixtures.ts --program <magpi_program.so> --validator <solana-test-validator>');

type Recorded = {owner: string; lamports: string; executable: boolean; data: string};
type Fixture = {pool: string; owner: string; accounts: Record<string, Recorded | null>};
const fixture = (name: string): Fixture => JSON.parse(readFileSync(join(ROOT, `tests/fixtures/${name}.json`), 'utf8'));
const ANCHOR = 'anchor-adaptive-raydium-cpmm', REGIME = 'regime-adaptive-sol-usdc';

// ------------------------------------------------------------------ accounts the validator starts with
const owner = Keypair.generate();
const work = mkdtempSync(join(tmpdir(), 'magpi-local-fixtures-'));
const seeded: string[] = [];
function seed(key: string, account: Recorded) {
  const data = Buffer.from(account.data, 'base64');
  // The rent epoch is the largest u64, which JSON.stringify cannot write as a number.
  const json = JSON.stringify({pubkey: key, account: {lamports: Number(account.lamports), data: [account.data, 'base64'], owner: account.owner, executable: account.executable, rentEpoch: 0, space: data.length}})
    .replace('"rentEpoch":0', '"rentEpoch":18446744073709551615');
  const path = join(work, `${key}.json`);
  writeFileSync(path, json);
  seeded.push('--account', key, path);
}
/** A classic token account of the run's key holding `amount` atoms of `mint`. */
function seedTokens(mint: PublicKey, amount: bigint) {
  const data = Buffer.alloc(165);
  mint.toBuffer().copy(data, 0); owner.publicKey.toBuffer().copy(data, 32); data.writeBigUInt64LE(amount, 64); data[108] = 1;
  seed(associatedTokenAddress(owner.publicKey, mint).toBase58(), {owner: TOKEN_PROGRAM.toBase58(), lamports: '2039280', executable: false, data: data.toString('base64')});
}
// Everything in the old recordings that Magpi does not own (mints, the anchor's
// external pool and its vaults), plus the pair's anchor record. Pools, pages,
// positions, vaults and wallet accounts are created by this run.
const anchorFixture = fixture(ANCHOR), regimeFixture = fixture(REGIME);
const anchorRecord = createHash('sha256').update('account:Anchor').digest().subarray(0, 8);
const external = new Map<string, Recorded>();
for (const f of [anchorFixture, regimeFixture]) for (const [key, account] of Object.entries(f.accounts)) {
  if (!account || account.owner.startsWith('Sysvar')) continue;
  const data = Buffer.from(account.data, 'base64');
  const magpiOwned = account.owner === PROGRAM_ID.toBase58();
  const isAnchorRecord = magpiOwned && data.subarray(0, 8).equals(anchorRecord);
  const tokenAccount = account.owner === TOKEN_PROGRAM.toBase58() && data.length === 165;
  // Token accounts the pool or the old wallet own are re-created; the external pool's vaults are kept.
  const poolOrWallet = tokenAccount && [f.pool, f.owner].includes(new PublicKey(data.subarray(32, 64)).toBase58());
  if ((magpiOwned && !isAnchorRecord) || poolOrWallet) continue;
  external.set(key, account);
}
for (const [key, account] of external) seed(key, account);

const WSOL = new PublicKey('So11111111111111111111111111111111111111112');
const mintsOf = (f: Fixture) => { const d = Buffer.from(f.accounts[f.pool]!.data, 'base64'); return [new PublicKey(d.subarray(8, 40)), new PublicKey(d.subarray(40, 72))]; };
const [, fair] = mintsOf(anchorFixture), [, usdc] = mintsOf(regimeFixture);
seedTokens(fair, 100_000_000_000n);
seedTokens(usdc, 100_000_000n);

// ------------------------------------------------------------------ the validator
const RPC_PORT = 18899, FAUCET_PORT = 19900, GOSSIP_PORT = 18001, DYNAMIC = [18002, 18030] as const;
const free = (port: number) => new Promise<boolean>(done => { const s = createServer(); s.once('error', () => done(false)); s.listen(port, '127.0.0.1', () => s.close(() => done(true))); });
for (const port of [RPC_PORT, RPC_PORT + 1, FAUCET_PORT, GOSSIP_PORT]) if (!(await free(port))) {
  rmSync(work, {recursive: true, force: true});
  throw new Error(`port ${port} is in use; stop whatever holds it or change the ports in this script`);
}
const endpoint = `http://127.0.0.1:${RPC_PORT}`;
const child = spawn(validator, ['--ledger', join(work, 'ledger'), '--reset', '--quiet', '--bind-address', '127.0.0.1', '--rpc-port', String(RPC_PORT), '--faucet-port', String(FAUCET_PORT),
  '--gossip-port', String(GOSSIP_PORT), '--dynamic-port-range', `${DYNAMIC[0]}-${DYNAMIC[1]}`, '--bpf-program', PROGRAM_ID.toBase58(), resolve(program), ...seeded], {stdio: 'ignore'});
const exited = new Promise<void>(done => child.once('exit', () => done()));
/** Stop the validator this run started, wait for it to go, then remove its ledger. Safe to call twice. */
let stopping: Promise<void> | null = null;
const stop = () => stopping ??= (async () => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    const forced = setTimeout(() => child.kill('SIGKILL'), 15_000);
    await exited;
    clearTimeout(forced);
  }
  rmSync(work, {recursive: true, force: true});
})();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => void stop().then(() => process.exit(1)));
// Last resort when the process ends without passing through `stop` (an uncaught error).
process.on('exit', () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });

process.on('uncaughtException', error => { console.error(error); void stop().then(() => process.exit(1)); });
process.on('unhandledRejection', error => { console.error(error); void stop().then(() => process.exit(1)); });

const connection = new Connection(endpoint, 'confirmed');
for (let attempt = 0; ; attempt++) {
  if (child.exitCode !== null) throw new Error(`the validator exited with code ${child.exitCode}`);
  try { await connection.getLatestBlockhash(); break; } catch { if (attempt > 120) throw new Error('the validator did not start'); await new Promise(r => setTimeout(r, 500)); }
}
const deployed = await connection.getAccountInfo(PROGRAM_ID);
if (!deployed?.executable) throw new Error('the program is not deployed on the local validator');
await connection.confirmTransaction(await connection.requestAirdrop(owner.publicKey, 100_000_000_000), 'confirmed');

// ------------------------------------------------------------------ the recorded state
const magpi = new Magpi(connection);
async function send(label: string, plan: Plan<unknown>) {
  for (const warning of plan.warnings) console.log(`  ${label}: ${warning.code}`);
  const ready = await magpi.prepare(plan);
  for (const {transaction} of ready.plan.transactions) {
    transaction.sign([owner]);
    const signature = await connection.sendRawTransaction(transaction.serialize());
    const result = await connection.confirmTransaction({signature, blockhash: ready.blockhash, lastValidBlockHeight: ready.lastValidBlockHeight}, 'confirmed');
    if (result.value.err) throw new Error(`${label} failed: ${JSON.stringify(result.value.err)}`);
  }
  console.log(`${label}: landed`);
}
const record = (name: string, pool: PublicKey, baseAtoms: bigint, quoteAtoms: bigint) =>
  execFileSync(process.execPath, ['--import', 'tsx', join(ROOT, 'tools/record-snapshot.ts'), name, pool.toBase58(), owner.publicKey.toBase58(), '1', String(baseAtoms), String(quoteAtoms)],
    {cwd: ROOT, stdio: 'inherit', env: {...process.env, MAGPI_RPC_URL: endpoint}});
const user = owner.publicKey;

// Use immutable minimum fees distinct from the abandoned mainnet pools.
// Anchor Adaptive, wrapped SOL against the launch token, 25 bins around the price; one trade each way leaves fees to claim.
{
  const plan = await magpi.plan.createPool({
    creator: user, mintA: WSOL, mintB: fair, binStepBps: 10, minFeeRatePpb: 1_000_001, feePolicy: {kind: 'anchorAdaptive', maxFeeRatePpb: 990_000_000, edgeBps: 1}, initialActiveBinId: 5716,
    deposit: {positionId: 1n, range: {lowerBin: 5704, upperBin: 5728}, maxBaseAtoms: 150_000_000n, maxQuoteAtoms: 53_500_000_000n},
  });
  const pool = plan.preview.pool;
  await send('anchor pool', plan);
  await send('anchor sell', await magpi.plan.swap({pool, user, sell: 'base', amountInAtoms: 2_000_000n}));
  // The wrapped-SOL account stays open and holds less than the recorded sale, as a real wallet's would.
  await send('anchor buy', await magpi.plan.swap({pool, user, sell: 'quote', amountInAtoms: 600_000_000n, unwrapSol: false}));
  record(ANCHOR, pool, 5_000_000n, 1_000_000_000n);
}

// Regime Adaptive, wrapped SOL against the dollar token. The position is then moved above the price with the
// pool price synced below it: it holds asks only, and its quote is parked as principal credit.
{
  const plan = await magpi.plan.createPool({
    creator: user, mintA: WSOL, mintB: usdc, binStepBps: 10, minFeeRatePpb: 900_001,
    feePolicy: {kind: 'regimeAdaptive', maxFeeRatePpb: 100_000_000, filterSeconds: 30, decaySeconds: 600, reductionBps: 5000, control: 40_000, maximumAccumulator: 350_000, directionSameBps: 10_000},
    initialActiveBinId: -2440, deposit: {positionId: 1n, range: {lowerBin: -2446, upperBin: -2426}, maxBaseAtoms: 530_000_000n, maxQuoteAtoms: 2_000_000n},
  });
  const pool = plan.preview.pool;
  await send('regime pool', plan);
  await send('regime sell', await magpi.plan.swap({pool, user, sell: 'base', amountInAtoms: 1_000_000n}));
  await send('regime park', await magpi.plan.recentre({pool, owner: user, positionId: 1n, centre: {bin: -2451}, range: {lowerBin: -2446, upperBin: -2426}, syncPoolPrice: true}));
  record(REGIME, pool, 5_000_000n, 500_000n);
}
await stop();
console.log('fixtures recorded; run `npm run check`');
// The connection keeps trying to reach the stopped validator; end the process here.
process.exit(0);
