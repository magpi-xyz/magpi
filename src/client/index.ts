/**
 * The online client: read chain state, plan flows, simulate and prepare them.
 *
 * ```ts
 * const magpi = new Magpi(connection);
 * const plan = await magpi.plan.openPosition({pool, owner, range: {below: 12, above: 12}, maxBaseAtoms, maxQuoteAtoms});
 * console.log(plan.describe());            // what it does, what it costs
 * const ready = await magpi.prepare(plan);  // simulated, fresh blockhash, tight compute limit
 * // sign ready.plan.transactions[i].transaction and send, in order
 * ```
 *
 * The client never holds a key, never signs and never sends.
 */
import type {Connection, PublicKey} from '@solana/web3.js';
import {planCreatePool, planSyncActiveBin, type CreatePoolInput, type SyncInput} from './create.js';
import {planDeposit, planExitPosition, planOpenPosition, planRecentrePosition, planSettlePositionFees, planWithdraw,
  type DepositInput, type ExitInput, type OpenPositionInput, type RecentreInput, type SettleFeesInput, type WithdrawInput} from './liquidity.js';
import {preparePlan, simulatePlan, type Plan} from './plan.js';
import {findPools, loadPool, type LoadPoolOptions} from './pool.js';
import {findPositions, loadPosition, type LoadPositionOptions} from './position.js';
import {planSwap, quoteSwap, type SwapInput} from './trade.js';

export class Magpi {
  constructor(readonly connection: Connection) {}

  /** A pool as it stood at one slot: state, tokens, pages, anchor, quote context. */
  pool(address: PublicKey, options?: LoadPoolOptions) { return loadPool(this.connection, address, options); }
  /** A pool and one of its positions at one slot. */
  position(p: {pool: PublicKey; owner: PublicKey; positionId: bigint}, options?: LoadPositionOptions) { return loadPosition(this.connection, p, options); }
  /** Every pool of a pair. */
  findPools(mintA: PublicKey, mintB: PublicKey) { return findPools(this.connection, mintA, mintB); }
  /** Every position of an owner, optionally in one pool. */
  findPositions(p: {owner: PublicKey; pool?: PublicKey}) { return findPositions(this.connection, p); }
  /** Quote a swap without building it. */
  async quote(input: SwapInput) { return (await quoteSwap(this.connection, input)).quote; }

  /** Flow planners. Each returns an unsigned `Plan`. */
  readonly plan = {
    swap: (input: SwapInput) => planSwap(this.connection, input),
    createPool: (input: CreatePoolInput) => planCreatePool(this.connection, input),
    openPosition: (input: OpenPositionInput) => planOpenPosition(this.connection, input),
    deposit: (input: DepositInput) => planDeposit(this.connection, input),
    recentre: (input: RecentreInput) => planRecentrePosition(this.connection, input),
    withdraw: (input: WithdrawInput) => planWithdraw(this.connection, input),
    settleFees: (input: SettleFeesInput) => planSettlePositionFees(this.connection, input),
    exit: (input: ExitInput) => planExitPosition(this.connection, input),
    syncActiveBin: (input: SyncInput) => planSyncActiveBin(this.connection, input),
  };

  /** Simulate a plan's first transaction against current state. No signature needed. */
  simulate(plan: Plan<unknown>) { return simulatePlan(this.connection, plan); }
  /** Simulate, then rebuild with a fresh blockhash and a compute limit sized from the simulation. Throws with a diagnosis if it would fail. */
  prepare<T>(plan: Plan<T>, options?: {microLamports?: bigint}) { return preparePlan(this.connection, plan, options); }
}

export * from './accounts.js';
export * from './anchor.js';
export * from './create.js';
export * from './directory.js';
export * from './errors.js';
export * from './intent.js';
export * from './liquidity.js';
export * from './plan.js';
export * from './pool.js';
export * from './position.js';
export * from './price.js';
export * from './tokens.js';
export * from './trade.js';
