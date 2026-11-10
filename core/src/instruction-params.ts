// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
import type {BinPlacement} from './bin-placement.js';
/** Exact native instruction parameter structs, in the same names/order as MAGPI_IDL.
 * Integers are token atoms or shares, never UI decimals. Base/quote follow the
 * pool's canonical mint order. Encoding these labels does not change wire bytes.
 */
export type AddLiquidityParams = {
 bin_placement?: BinPlacement;
 /** Observed active bin; execution checks the live bin against the permitted drift. */
 expected_active_bin_id: number;
 /** Absolute bin-count tolerance, not price basis points. Zero pins the exact bin. */
 max_active_bin_slippage: number;
 /** Maximum wallet-gross debits, including any Token-2022 transfer tax. Only
  * placed atoms leave the wallet. */
 max_base_amount: bigint;
 max_quote_amount: bigint;
 /** Compact `(bin, weight)` pairs; use encodeTargetBins. The live active
  * bin decides each bin's asset and amounts at execution. */
 target_bins: Uint8Array;
};
export type MoveLiquidityParams = {
 sync?: {target_active_bin_id:number}|null;
 bin_placement?: BinPlacement;
 expected_active_bin_id: number;
 /** Absolute bin-count tolerance, not basis points. */
 max_active_bin_slippage: number;
 /** Compact share fractions in parts per million; use encodeMoveSources.
  * Empty bytes select no source bins (a draw from principal credit alone). */
 source_bins: Uint8Array;
 /** Principal credit to draw per asset; the lesser of balance and request is
  * drawn, and `2n**64n-1n` draws everything. */
 principal_credit_base: bigint;
 principal_credit_quote: bigint;
 /** Compact `(bin, weight)` pairs; empty bytes park every released atom as principal credit. */
 target_bins: Uint8Array;
 /** Opt in to redeploying fees already owned by this position. */
 compound_fees: boolean;
 /** Minimum tokens placed, including explicitly compounded fees; not minimum parked credit. */
 min_base_redeployed: bigint;
 min_quote_redeployed: bigint;
};
export type CompoundFeesParams = {
 bin_placement?: BinPlacement;
 expected_active_bin_id: number;
 max_active_bin_slippage: number;
 /** Compact selected fee-source IDs; empty uses only already-retained credit. */
 source_bin_ids: Uint8Array;
 /** Compact `(bin, weight)` pairs; unplaced credit stays fee credit. */
 target_bins: Uint8Array;
 min_base_compounded: bigint;
 min_quote_compounded: bigint;
};
export type InitializePoolParams = {
 /** Fixed-grid bin spacing in basis points. */
 bin_step_bps: number;
 /** Minimum swap fee in parts per billion (1_000_000_000 = 100%). */
 min_fee_rate_ppb: number;
 /** Validated policy bytes; use encodePolicy. */
 fee_policy: Uint8Array;
 /** Initial active bin in canonical base/quote orientation; excluded from pool identity. */
 initial_active_bin_id: number;
};
export type SwapParams = {
 buy_base: boolean;
 /** Exact wallet-gross input, including any input transfer tax. */
 amount_in: bigint;
 /** Minimum wallet-net output after output tax. Zero waives the receipt bound;
  * Anchor's additional anchor-output rules still apply. */
 min_amount_out: bigint;
};

/** Internal boundary check: a mixed legacy/current request must not lose intent. */
export function rejectLegacyParameterNames(value:object,names:readonly string[]):void {
 for(const name of names)if(Object.hasOwn(value,name))throw Error(`Retired parameter ${name}; use the current Magpi API name`);
}

/** Retired ABI 38 wire/request names. Deposits, moves and compounds carry one
 * weight per bin (`target_bins`); a move never refunds; claims take maxima. */
export const RETIRED_LIQUIDITY_PARAMETERS=Object.freeze(['expectedActive','maxActiveDelta','compound','refund','allowRefund','allow_refund','minBaseMoved','minQuoteMoved','deposit_rows','source_rows','target_rows','removal_rows','side'] as const);
/** Retired per-target fields: amounts, per-asset PPM weights and share minima
 * were decided off-chain; execution now allocates by one weight per bin. */
export const RETIRED_TARGET_FIELDS=Object.freeze(['baseWeight','quoteWeight','baseWeightPpm','quoteWeightPpm','base_weight_ppm','quote_weight_ppm','maxBase','maxQuote','max_base_amount','max_quote_amount','minShares','min_shares','minimumShares'] as const);

/** Validate only request/guard and native target boundaries. Do not traverse
 * snapshots, source schemas or application-side rational deposit rows. */
export function rejectLegacyLiquidityParameters(value:object):void {
 const root=value as Record<string,unknown>;
 const action=root.action as Record<string,unknown>|undefined;
 for(const candidate of [root,root.guard,action,action?.guard]){
  if(!candidate||typeof candidate!=='object')continue;
  rejectLegacyParameterNames(candidate,RETIRED_LIQUIDITY_PARAMETERS);
  const record=candidate as Record<string,unknown>;
  if(record.sync&&typeof record.sync==='object')rejectLegacyParameterNames(record.sync,['expirySlot','expiry_slot']);
  if(Array.isArray(record.targets))for(const row of record.targets){
   if(row&&typeof row==='object')rejectLegacyParameterNames(row,RETIRED_TARGET_FIELDS);
  }
  if(Array.isArray(record.layers))for(const row of record.layers){
   if(row&&typeof row==='object')rejectLegacyParameterNames(row,['baseWeight','quoteWeight']);
  }
 }
}
