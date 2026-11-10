/**
 * A plan: what a flow will do, as unsigned transactions plus everything a
 * person or an agent needs to decide whether to sign.
 *
 * Every flow in this SDK returns a `Plan`. The SDK never signs and never
 * sends: the caller signs `plan.transactions` and submits them in order.
 */
import {PublicKey, type Connection, type TransactionInstruction, type VersionedTransaction} from '@solana/web3.js';
import {MagpiSimulationError, diagnoseMagpiFailure, type MagpiFailureDiagnostic} from '../../core/src/agent-diagnostics.js';
import {summarizeMagpiInstructions} from '../../core/src/agent-plan.js';
import {packInstructionGroups} from '../../core/src/atomic-transaction.js';

export type PlanAction = 'swap' | 'createPool' | 'openPosition' | 'deposit' | 'recentre' | 'withdraw' | 'settleFees' | 'exit' | 'syncActiveBin';

export type RentSummary = {
  /** Lamports this plan pays into accounts: bin pages, the position and new token accounts. */
  paidLamports: bigint;
  /** The part of `paidLamports` that goes to bin pages. Page rent is never refunded. */
  pageLamports: bigint;
  /** Lamports this plan returns to the owner (position shrink or close). */
  refundedLamports: bigint;
  /** Bin pages this plan creates. */
  newPages: number[];
};

export type PlannedTransaction = {
  /** Unsigned. Sign with every key in `signers`, then send. */
  transaction: VersionedTransaction;
  /** The operation instructions, without the compute-budget prefix. */
  instructions: TransactionInstruction[];
  computeUnitLimit: number;
  wireBytes: number;
  signers: PublicKey[];
};

export type Plan<TPreview = Record<string, unknown>> = {
  action: PlanAction;
  payer: PublicKey;
  /** Slot of the snapshot the plan was built from. Re-plan when the pool has moved on. */
  slot: number;
  /** Instruction groups in order. A group always lands whole. */
  groups: TransactionInstruction[][];
  /** True when every group must stay in its own transaction (a staged exit). */
  separateGroups: boolean;
  /** Priority fee the plan was built with, micro-lamports per compute unit. `preparePlan` keeps it unless told otherwise. */
  microLamports: bigint;
  /** The fewest transactions that carry the groups, in order. */
  transactions: PlannedTransaction[];
  /** True when the whole plan is one transaction: it lands entirely or not at all. */
  atomic: boolean;
  rent: RentSummary;
  /** What the flow expects to happen (amounts, bins, prices). Flow-specific. */
  preview: TPreview;
  /** Things to read before signing. */
  warnings: string[];
  /** A JSON-safe description: decoded instructions, rent, preview and warnings. */
  describe(): Json;
};

/** Plain JSON: what `JSON.stringify` accepts without a replacer. */
export type Json = null | boolean | string | number | Json[] | {[key: string]: Json};

/**
 * Convert SDK values to plain JSON without losing precision: bigints become
 * decimal strings, addresses base58 strings, bytes base64. Token amounts stay
 * in atoms. Non-finite numbers are refused.
 */
export function toJson(value: unknown): Json {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw new Error('Cannot describe a non-finite number'); return value; }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return {encoding: 'base64', bytes: Buffer.from(value).toString('base64')};
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value === 'object') {
    if ('toBase58' in value && typeof value.toBase58 === 'function') return value.toBase58() as string;
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && typeof v !== 'function').map(([k, v]) => [k, toJson(v)]));
  }
  throw new Error(`Cannot describe a value of type ${typeof value}`);
}

/** Placeholder blockhash for plans that have not been prepared for sending yet. */
export const UNSET_BLOCKHASH = PublicKey.default.toBase58();
/** The cluster's per-transaction compute ceiling. */
export const MAX_COMPUTE_UNITS = 1_400_000;

const noRent = (): RentSummary => ({paidLamports: 0n, pageLamports: 0n, refundedLamports: 0n, newPages: []});
const STAGED = (count: number) => `This plan needs ${count} transactions: they do not fit one packet. They are not atomic together; send them in order and re-read state if one fails.`;

export type BuildOptions = {
  /** Priority fee, micro-lamports per compute unit. Default 0. */
  microLamports?: bigint;
  /** A recent blockhash. Without one the transactions carry a placeholder: call `preparePlan` before signing. */
  recentBlockhash?: string;
  /** Compute limit per transaction. Default 1,400,000 (the ceiling); `preparePlan` tightens it from a simulation. */
  computeUnitLimit?: number;
};

function pack(payer: PublicKey, groups: TransactionInstruction[][], options: BuildOptions, separateGroups = false): PlannedTransaction[] {
  const packGroups = (list: TransactionInstruction[][]) => packInstructionGroups({
    payer, groups: list,
    recentBlockhash: options.recentBlockhash ?? UNSET_BLOCKHASH,
    computeUnitLimit: options.computeUnitLimit ?? MAX_COMPUTE_UNITS,
    microLamports: options.microLamports ?? 0n,
  }).transactions;
  const packed = separateGroups ? groups.flatMap(group => packGroups([group])) : packGroups(groups);
  return packed.map(t => {
    const message = t.transaction.message;
    return {
      transaction: t.transaction, instructions: t.instructions, computeUnitLimit: t.computeUnitLimit, wireBytes: t.wireBytes,
      signers: message.staticAccountKeys.slice(0, message.header.numRequiredSignatures),
    };
  });
}

/** Assemble a plan: pack the groups into the fewest transactions and attach the description. */
export function buildPlan<TPreview>(p: {
  action: PlanAction; payer: PublicKey; slot: number; groups: TransactionInstruction[][];
  rent?: RentSummary; preview: TPreview; warnings?: string[];
  /** Keep every group in its own transaction instead of packing them together. */
  separateGroups?: boolean;
  /** Refuse the plan when the rent it pays (storage and token accounts together) exceeds this. */
  maxRentLamports?: bigint;
} & BuildOptions): Plan<TPreview> {
  const groups = p.groups.filter(group => group.length > 0);
  const separateGroups = p.separateGroups ?? false;
  const transactions = pack(p.payer, groups, p, separateGroups);
  const warnings = [...(p.warnings ?? [])];
  const rent = p.rent ?? noRent();
  if (p.maxRentLamports !== undefined && rent.paidLamports > p.maxRentLamports) throw new Error(`This plan pays ${rent.paidLamports} lamports of rent, more than maxRentLamports (${p.maxRentLamports}).`);
  if (transactions.length > 1) warnings.push(STAGED(transactions.length));
  const plan: Plan<TPreview> = {
    action: p.action, payer: p.payer, slot: p.slot, groups, separateGroups, microLamports: p.microLamports ?? 0n, transactions, atomic: transactions.length === 1,
    rent, preview: p.preview, warnings,
    describe: () => toJson({
      action: plan.action, slot: plan.slot, atomic: plan.atomic, rent: plan.rent, preview: plan.preview, warnings: plan.warnings,
      transactions: plan.transactions.map(t => ({
        wireBytes: t.wireBytes, computeUnitLimit: t.computeUnitLimit, signers: t.signers,
        instructions: summarizeMagpiInstructions(t.instructions).map(i => ({program: i.programId, name: i.name, status: i.status, description: i.description, arguments: i.arguments})),
      })),
    }),
  };
  return plan;
}

export type SimulationResult = {
  ok: boolean;
  unitsConsumed: number | null;
  /** The RPC's error value, `null` on success. */
  error: unknown;
  logs: string[];
  /** What failed and what to do next, when the simulation failed. */
  diagnostic: MagpiFailureDiagnostic | null;
};

type Simulator = Pick<Connection, 'simulateTransaction'>;

/**
 * Simulate the plan's first transaction against current chain state (no
 * signatures needed). Later transactions of a multi-transaction plan depend
 * on the earlier ones landing and cannot be simulated ahead.
 */
export async function simulatePlan(connection: Simulator, plan: Plan<unknown>): Promise<SimulationResult> {
  const response = await connection.simulateTransaction(plan.transactions[0].transaction, {sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed'});
  const {err, logs, unitsConsumed} = response.value;
  return {ok: err === null, unitsConsumed: unitsConsumed ?? null, error: err, logs: logs ?? [], diagnostic: err === null ? null : diagnoseMagpiFailure(err, logs)};
}

/** Compute limit from a simulated cost: 30% headroom plus 20,000 units, capped at the ceiling. */
export const computeLimitFor = (unitsConsumed: number): number => Math.min(MAX_COMPUTE_UNITS, Math.ceil(unitsConsumed * 1.3) + 20_000);

/**
 * Make a plan ready to sign.
 *
 * Simulates it, throws `MagpiSimulationError` (with a diagnosis) if it would
 * fail, then rebuilds the transactions with a fresh blockhash and a compute
 * limit sized from the simulation. Priority fees are charged on the limit, not
 * on use, so a tight limit is cheaper. A plan of several transactions keeps
 * the ceiling on all of them (only the first can be simulated ahead).
 * The priority fee is the one the plan was built with unless `microLamports`
 * is given here.
 */
export async function preparePlan<TPreview>(
  connection: Simulator & Pick<Connection, 'getLatestBlockhash'>,
  plan: Plan<TPreview>,
  options: {microLamports?: bigint} = {},
): Promise<{plan: Plan<TPreview>; simulation: SimulationResult; blockhash: string; lastValidBlockHeight: number}> {
  const simulation = await simulatePlan(connection, plan);
  if (!simulation.ok) throw new MagpiSimulationError(simulation.error, simulation.logs);
  const {blockhash, lastValidBlockHeight} = await connection.getLatestBlockhash('confirmed');
  const microLamports = options.microLamports ?? plan.microLamports;
  const build = (computeUnitLimit: number) => pack(plan.payer, plan.groups, {recentBlockhash: blockhash, microLamports, computeUnitLimit}, plan.separateGroups);
  let transactions = build(MAX_COMPUTE_UNITS);
  if (transactions.length === 1 && simulation.unitsConsumed !== null) transactions = build(computeLimitFor(simulation.unitsConsumed));
  // A priority price adds bytes: the packing can change, and the plan must say so.
  const warnings = plan.warnings.filter(w => !/^This plan needs \d+ transactions/.test(w));
  if (transactions.length > 1) warnings.push(STAGED(transactions.length));
  const prepared: Plan<TPreview> = {...plan, microLamports, transactions, warnings, atomic: transactions.length === 1};
  prepared.describe = () => {
    const before = plan.describe() as {transactions: Json[]} & Record<string, Json>;
    return toJson({...before, atomic: prepared.atomic, warnings: prepared.warnings, transactions: prepared.transactions.map(t => ({
      wireBytes: t.wireBytes, computeUnitLimit: t.computeUnitLimit, signers: t.signers,
      instructions: summarizeMagpiInstructions(t.instructions).map(i => ({program: i.programId, name: i.name, status: i.status, description: i.description, arguments: i.arguments})),
    }))});
  };
  return {plan: prepared, simulation, blockhash, lastValidBlockHeight};
}
