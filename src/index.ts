/**
 * Magpi SDK.
 *
 * - `Magpi` and the planners: read chain state and plan every trader and
 *   liquidity-provider flow as unsigned transactions (`./client`).
 * - `analytics`: read-only views such as a position's range, value and fees.
 * - `strategies`: the interface market-making strategies implement, with examples.
 * - `@magpi/sdk/core`: the low-level builders, decoders, previews and planners
 *   the above are made of, for callers that manage their own snapshots.
 */
export * from './client/index.js';
export * as analytics from './analytics/index.js';
export * as strategies from './strategies/index.js';
export {describePosition, type PositionSummary} from './analytics/index.js';
export {PROGRAM_ID} from '../core/src/index.js';
export {MagpiSimulationError, diagnoseMagpiFailure, assessMagpiSubmission, type MagpiFailureDiagnostic} from '../core/src/agent-diagnostics.js';
export {AtomicTransactionError} from '../core/src/atomic-transaction.js';
export {CreationError} from '../core/src/creation.js';
export {decodeMagpiEvent, recordedMagpiEvents, type MagpiEvent} from '../core/src/events.js';
export type {Policy, TargetBin} from '../core/src/market.js';
