/**
 * Plan a new pool with its first position in one transaction, and simulate it.
 * Read-only: nothing is signed or sent.
 *
 *   MAGPI_RPC_URL=...  MAGPI_CREATOR=<wallet>  MAGPI_MINT_A=<mint>  MAGPI_MINT_B=<mint> \
 *   MAGPI_PRICE_OF=<one of the mints>  MAGPI_PRICE=<units of the other token per one of it> \
 *   MAGPI_POLICY=regime|anchor  [MAGPI_BIN_STEP_BPS=25]  [MAGPI_MIN_FEE_PPB=1000000] \
 *   [MAGPI_BASE_ATOMS=1000000]  [MAGPI_QUOTE_ATOMS=1000000]  [MAGPI_BINS_EACH_SIDE=4] \
 *   npx tsx examples/create-pool.ts
 *
 * Amounts are per the pool's base and quote: the base is the mint that sorts
 * lower by address bytes (`canonicalPair` returns `[base, quote]`).
 *
 * `anchor` prices the pool against the pair's admitted external pool (it must
 * already be admitted for the pair); `regime` uses the built-in volatility fee
 * preset for the bin step.
 */
import {Connection, PublicKey} from '@solana/web3.js';
import {Magpi} from '../src/index.js';
import {ANCHOR_ADAPTIVE_DEFAULTS, regimeAdaptivePreset} from '../core/src/market.js';

const env = (name: string, fallback?: string): string => {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`Set ${name}`);
  return value;
};
const json = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v instanceof PublicKey ? v.toBase58() : v), 1);

const magpi = new Magpi(new Connection(env('MAGPI_RPC_URL'), 'confirmed'));
const binStepBps = Number(env('MAGPI_BIN_STEP_BPS', '25')), each = Number(env('MAGPI_BINS_EACH_SIDE', '4'));
const anchor = env('MAGPI_POLICY') === 'anchor';
const plan = await magpi.plan.createPool({
  creator: new PublicKey(env('MAGPI_CREATOR')), mintA: new PublicKey(env('MAGPI_MINT_A')), mintB: new PublicKey(env('MAGPI_MINT_B')),
  binStepBps, minFeeRatePpb: Number(env('MAGPI_MIN_FEE_PPB', '1000000')),
  feePolicy: anchor ? ANCHOR_ADAPTIVE_DEFAULTS.feePolicy : regimeAdaptivePreset(binStepBps),
  initialPrice: {of: new PublicKey(env('MAGPI_PRICE_OF')), price: env('MAGPI_PRICE')},
  deposit: {range: {below: each, above: each}, maxBaseAtoms: BigInt(env('MAGPI_BASE_ATOMS', '1000000')), maxQuoteAtoms: BigInt(env('MAGPI_QUOTE_ATOMS', '1000000'))},
});
console.log(json({preview: plan.preview, rent: plan.rent, transactions: plan.transactions.map(t => ({bytes: t.wireBytes, instructions: t.instructions.length})), warnings: plan.warnings}));
const simulation = await magpi.simulate(plan);
console.log(json({simulated: simulation.ok, units: simulation.unitsConsumed, diagnostic: simulation.diagnostic, logs: simulation.ok ? [] : simulation.logs.slice(-6)}));
process.exitCode = simulation.ok ? 0 : 1;
