/**
 * Look around: the pools of a pair, and the positions of a wallet with their
 * price range, value and unclaimed fees. Read-only.
 *
 *   MAGPI_RPC_URL=...  [MAGPI_MINT_A=<mint> MAGPI_MINT_B=<mint>]  [MAGPI_OWNER=<wallet>]  npx tsx examples/inspect.ts
 */
import {Connection, PublicKey} from '@solana/web3.js';
import {Magpi, describePosition, poolPrice} from '../src/index.js';

const json = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v instanceof PublicKey ? v.toBase58() : v));
if (!process.env.MAGPI_RPC_URL) throw new Error('Set MAGPI_RPC_URL');
const magpi = new Magpi(new Connection(process.env.MAGPI_RPC_URL, 'confirmed'));

if (process.env.MAGPI_MINT_A && process.env.MAGPI_MINT_B) {
  for (const found of await magpi.findPools(new PublicKey(process.env.MAGPI_MINT_A), new PublicKey(process.env.MAGPI_MINT_B))) {
    const pool = await magpi.pool(found.address, {pages: 'none'});
    console.log(json({
      pool: pool.address, policy: pool.state.policy, binStepBps: pool.state.step, minFeeRatePpb: pool.state.minimum, activeBin: pool.state.active, price: poolPrice(pool),
      principal: {baseAtoms: pool.state.principalBase, quoteAtoms: pool.state.principalQuote}, swapsEnabled: pool.state.swapsEnabled, depositsEnabled: pool.state.depositsEnabled,
    }));
  }
}
if (process.env.MAGPI_OWNER) {
  const owner = new PublicKey(process.env.MAGPI_OWNER);
  for (const found of await magpi.findPositions({owner})) {
    const {pool, position} = await magpi.position({pool: found.pool, owner, positionId: found.positionId});
    if (position) console.log(json(describePosition(pool, position)));
  }
}
