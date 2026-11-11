/**
 * The shape of a market-making strategy.
 *
 * A strategy looks at one position at one moment and decides: hold, or act
 * with a plan. It never signs and never sends. Whoever runs it reviews or
 * simulates the plan, signs it and submits it. That split keeps strategies
 * easy to test (feed a snapshot, check the decision) and safe to share.
 *
 * To add a strategy, implement `Strategy`, keep every threshold in its config
 * (no built-in numbers that only suit one market), and add a test that feeds
 * it snapshots. See CONTRIBUTING.md.
 */
import type {PublicKey} from '@solana/web3.js';
import {describePosition, type PositionSummary} from '../analytics/position.js';
import type {Magpi} from '../client/index.js';
import type {Plan} from '../client/plan.js';
import type {Pool} from '../client/pool.js';
import type {Position} from '../client/position.js';

/** The position a strategy looks after. */
export type StrategyTarget = {pool: PublicKey; owner: PublicKey; positionId: bigint};

/** What a strategy sees when it decides: the client, the target and the pool and position at one slot. */
export type StrategyContext = {
  magpi: Magpi;
  target: StrategyTarget;
  /** The pool and position as they stood at one slot. */
  pool: Pool;
  position: Position | null;
  /** The position's range, value and fees; `null` when it does not exist. */
  summary: PositionSummary | null;
};

/** A strategy's answer: hold, or act with an unsigned plan. */
export type StrategyDecision =
  | {action: 'hold'; reason: string}
  /** `plan` is unsigned. Simulate or review it, then sign and send it. */
  | {action: 'act'; reason: string; plan: Plan<unknown>};

/** A market-making strategy: given one position at one moment, hold or return a plan. */
export interface Strategy<TConfig> {
  /** Short, stable identifier. */
  readonly name: string;
  /** One paragraph in plain words: what it watches and what it does. */
  describe(config: TConfig): string;
  /** Look at the position and decide. Never signs or sends. */
  decide(context: StrategyContext, config: TConfig): Promise<StrategyDecision>;
}

/** Load the target at one slot and ask the strategy what to do. */
export async function evaluate<TConfig>(magpi: Magpi, strategy: Strategy<TConfig>, target: StrategyTarget, config: TConfig): Promise<StrategyDecision> {
  const {pool, position} = await magpi.position(target);
  return strategy.decide({magpi, target, pool, position, summary: position ? describePosition(pool, position) : null}, config);
}
