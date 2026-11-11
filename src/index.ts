/**
 * Magpi SDK: the stable public interface.
 *
 * Everything exported here follows the compatibility policy in
 * `docs/stability.md`: within a major version nothing is removed or renamed,
 * no signature narrows, and no function changes what it does. The list is
 * explicit on purpose; anything not named here is internal and may change.
 *
 * - `Magpi`: read chain state and plan every trader and liquidity-provider
 *   flow as unsigned transactions.
 * - `analytics`: read-only views such as a position's range, value and fees.
 * - `strategies`: the interface market-making strategies implement, with examples.
 * - `@magpi/sdk/core` (separate entry): the generated low-level builders and
 *   previews. Advanced and NOT covered by the policy: see `docs/stability.md`.
 */

// The client
export {Magpi, type Planners, type PositionKey, type PositionSnapshot, type PoolListing, type PositionListing, type PrepareOptions, type PreparedPlan} from './client/index.js';

// Plans
export type {Plan, PlanAction, PlanWarning, PlanWarningCode, PlannedTransaction, RentSummary, SimulationResult, BuildOptions, Json} from './client/plan.js';

// Flow inputs and previews
export type {SwapInput, SwapQuote} from './client/trade.js';
export type {CreatePoolInput, CreatePoolPreview, SyncInput, SyncPreview} from './client/create.js';
export type {
  LiquidityCommon, OpenPositionInput, OpenPositionPreview, DepositInput, DepositPreview, RecentreInput, RecentrePreview,
  WithdrawInput, WithdrawPreview, SettleFeesInput, SettleFeesPreview, ExitInput, ExitPreview, BinRange, PositionValue,
} from './client/liquidity.js';
export {MAX_POSITION_BINS, type RangeInput, type Shape, type ShapeInput} from './client/intent.js';

// Chain state
export type {Pool, PoolState, PoolToken, LoadPoolOptions, PageSelection} from './client/pool.js';
export type {Position, PositionState, LoadPositionOptions} from './client/position.js';
export {BINS_PER_PAGE, pageOfBin, type FundedPages} from './client/directory.js';
export type {AnchorContext, AnchorVenue} from './client/anchor.js';
export type {ChainAccount} from './client/accounts.js';
export type {Policy, RegimeAdaptivePolicy, RegimeVolatilityConfig, TargetBin, SnapshotContext, MarketAccount} from '../core/src/market.js';
export {decodeMarket, decodePosition} from '../core/src/state.js';

// Prices and amounts
export {binPrice, binPriceRatio, binFromPrice, poolPrice, toAtoms, fromAtoms, decimalToRatio, ratioToNumber, type PriceInput} from './client/price.js';
export type {ExactRatio} from '../core/src/strategy.js';

// Programs and addresses
export {PROGRAM_ID, TOKEN_PROGRAM} from '../core/src/index.js';
export {TOKEN_2022_PROGRAM, WRAPPED_SOL_MINT, associatedTokenAddress} from './client/tokens.js';
export {anchorAddress, canonicalPair} from './client/anchor.js';

// Errors
export {MagpiPlanError} from './client/errors.js';
export {AccountNotFoundError, IncoherentReadError} from './client/accounts.js';
export {MagpiSimulationError, diagnoseMagpiFailure, type MagpiFailureDiagnostic, type AgentNextAction} from '../core/src/agent-diagnostics.js';
export {AtomicTransactionError} from '../core/src/atomic-transaction.js';
export {CreationError, type CreationFailure} from '../core/src/creation.js';

// Events
export {decodeMagpiEvent, recordedMagpiEvents, type MagpiEvent, type LiquidityChanged, type Swapped, type RecordedEvent, type RecordedTransaction, type SettlementKind} from '../core/src/events.js';

// Analytics and strategies
export * as analytics from './analytics/index.js';
export * as strategies from './strategies/index.js';
export * as shapes from './shapes/index.js';
export type {LiquidityShape} from './shapes/index.js';
export {describePosition, type PositionSummary} from './analytics/index.js';
