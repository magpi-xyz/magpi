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
import type {ChainAccount} from './accounts.js';
import {planCreatePool, planSyncActiveBin, type CreatePoolInput, type CreatePoolPreview, type SyncInput, type SyncPreview} from './create.js';
import {planDeposit, planExitPosition, planOpenPosition, planRecentrePosition, planSettlePositionFees, planWithdraw,
  type DepositInput, type DepositPreview, type ExitInput, type ExitPreview, type OpenPositionInput, type OpenPositionPreview,
  type RecentreInput, type RecentrePreview, type SettleFeesInput, type SettleFeesPreview, type WithdrawInput, type WithdrawPreview} from './liquidity.js';
import {preparePlan, simulatePlan, type Plan, type SimulationResult} from './plan.js';
import {findPools, loadPool, type LoadPoolOptions, type Pool, type PoolState} from './pool.js';
import {findPositions, loadPosition, type LoadPositionOptions, type Position, type PositionState} from './position.js';
import {planSwap, quoteSwap, type SwapInput, type SwapQuote} from './trade.js';
import {checkOptions, keysOf} from './options.js';

/** Where a position lives: its pool, its owner and the owner's id for it. */
export type PositionKey = {pool: PublicKey; owner: PublicKey; positionId: bigint};
/** A pool and one of its positions read at one slot. `position` is `null` when it does not exist. */
export type PositionSnapshot = {pool: Pool; position: Position | null; positionAccount: ChainAccount | null};
/** A pool found by `findPools`: its address and decoded state. */
export type PoolListing = {address: PublicKey; state: PoolState};
/** A position found by `findPositions`: its address, pool, id and decoded state. */
export type PositionListing = {address: PublicKey; pool: PublicKey; positionId: bigint; state: PositionState};
/** Options for `prepare`. */
export type PrepareOptions = {
  /** Priority fee, micro-lamports per compute unit. Default: the one the plan was built with. */
  microLamports?: bigint;
};
/** A plan ready to sign: rebuilt with a fresh blockhash and a compute limit from its simulation. */
export type PreparedPlan<T> = {plan: Plan<T>; simulation: SimulationResult; blockhash: string; lastValidBlockHeight: number};

/** The flow planners. Each returns an unsigned `Plan`; none signs or sends. */
export type Planners = {
  swap(input: SwapInput): Promise<Plan<SwapQuote>>;
  createPool(input: CreatePoolInput): Promise<Plan<CreatePoolPreview>>;
  openPosition(input: OpenPositionInput): Promise<Plan<OpenPositionPreview>>;
  deposit(input: DepositInput): Promise<Plan<DepositPreview>>;
  recentre(input: RecentreInput): Promise<Plan<RecentrePreview>>;
  withdraw(input: WithdrawInput): Promise<Plan<WithdrawPreview>>;
  settleFees(input: SettleFeesInput): Promise<Plan<SettleFeesPreview>>;
  exit(input: ExitInput): Promise<Plan<ExitPreview>>;
  syncActiveBin(input: SyncInput): Promise<Plan<SyncPreview>>;
};

const POSITION_KEY = keysOf<PositionKey>()(['pool', 'owner', 'positionId']);
const PREPARE_OPTIONS = keysOf<PrepareOptions>()(['microLamports']);
const POOL_OPTIONS = keysOf<LoadPoolOptions>()(['pages', 'extra', 'anchor']);
const POSITION_OPTIONS = keysOf<LoadPositionOptions>()(['pages', 'extra']);

/** The client: reads chain state at one slot and plans flows as unsigned transactions. It never holds a key, signs or sends. */
export class Magpi {
  /** The connection every read and simulation uses. */
  readonly connection: Connection;
  /** @param connection - Any `@solana/web3.js` connection. Reads use the `confirmed` commitment. */
  constructor(connection: Connection) { this.connection = connection; }

  /** A pool as it stood at one slot: state, tokens, pages, anchor, quote context. */
  async pool(address: PublicKey, options?: LoadPoolOptions): Promise<Pool> {
    if (options !== undefined) checkOptions(options, POOL_OPTIONS, 'pool');
    return loadPool(this.connection, address, options);
  }
  /** A pool and one of its positions at one slot. */
  async position(key: PositionKey, options?: LoadPositionOptions): Promise<PositionSnapshot> {
    checkOptions(key, POSITION_KEY, 'position');
    if (options !== undefined) checkOptions(options, POSITION_OPTIONS, 'position options');
    return loadPosition(this.connection, key, options);
  }
  /** Every pool of a pair, mints in either order. Uses `getProgramAccounts`, which some RPC providers restrict. */
  async findPools(mintA: PublicKey, mintB: PublicKey): Promise<PoolListing[]> { return findPools(this.connection, mintA, mintB); }
  /** Every position of an owner, optionally in one pool. Uses `getProgramAccounts`. */
  async findPositions(query: {owner: PublicKey; pool?: PublicKey}): Promise<PositionListing[]> {
    checkOptions(query, ['owner', 'pool'], 'findPositions');
    return findPositions(this.connection, query);
  }
  /** Quote a swap without building it. */
  async quote(input: SwapInput): Promise<SwapQuote> { return (await quoteSwap(this.connection, input)).quote; }

  /** Flow planners. Each returns an unsigned `Plan`. */
  readonly plan: Planners = {
    swap: input => planSwap(this.connection, input),
    createPool: input => planCreatePool(this.connection, input),
    openPosition: input => planOpenPosition(this.connection, input),
    deposit: input => planDeposit(this.connection, input),
    recentre: input => planRecentrePosition(this.connection, input),
    withdraw: input => planWithdraw(this.connection, input),
    settleFees: input => planSettlePositionFees(this.connection, input),
    exit: input => planExitPosition(this.connection, input),
    syncActiveBin: input => planSyncActiveBin(this.connection, input),
  };

  /** Simulate a plan's first transaction against current state. No signature needed. */
  async simulate(plan: Plan<unknown>): Promise<SimulationResult> { return simulatePlan(this.connection, plan); }
  /** Simulate, then rebuild with a fresh blockhash and a compute limit sized from the simulation. Throws `MagpiSimulationError` with a diagnosis if it would fail. */
  async prepare<T>(plan: Plan<T>, options?: PrepareOptions): Promise<PreparedPlan<T>> {
    if (options !== undefined) checkOptions(options, PREPARE_OPTIONS, 'prepare');
    return preparePlan(this.connection, plan, options);
  }
}
