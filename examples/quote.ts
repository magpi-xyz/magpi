/**
 * Quote a swap and show the plan that would execute it. Read-only.
 *
 *   MAGPI_RPC_URL=...  MAGPI_POOL=<pool>  MAGPI_USER=<wallet>  MAGPI_SELL=base|quote  MAGPI_AMOUNT_ATOMS=1000000  npx tsx examples/quote.ts
 */
import {Connection, PublicKey} from '@solana/web3.js';
import {Magpi} from '../src/index.js';

const env = (name: string): string => { const value = process.env[name]; if (!value) throw new Error(`Set ${name}`); return value; };
const magpi = new Magpi(new Connection(env('MAGPI_RPC_URL'), 'confirmed'));
const plan = await magpi.plan.swap({pool: new PublicKey(env('MAGPI_POOL')), user: new PublicKey(env('MAGPI_USER')), sell: env('MAGPI_SELL') as 'base' | 'quote', amountInAtoms: BigInt(env('MAGPI_AMOUNT_ATOMS'))});
console.log(JSON.stringify(plan.describe(), null, 1));
const simulation = await magpi.simulate(plan);
console.log(JSON.stringify({simulated: simulation.ok, unitsConsumed: simulation.unitsConsumed, diagnostic: simulation.diagnostic}));
