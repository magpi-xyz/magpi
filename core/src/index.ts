// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
import "./idl.js";
import { PublicKey } from "@solana/web3.js";
export const PROGRAM_ID = new PublicKey(
  "7gEoq4YMZyJiyiJ7fN72h7zSpmRNMGsQWFg2vVsAvt52",
);
export const TOKEN_PROGRAM = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
);
export const Q = 1n << 64n;
export const BIN_COUNT = 256;
export const MAX_BIN_STEP_BPS = 500;
export const MAX_SWAP_FEE_BPS = 1000;
export const PROTOCOL_SHARE_BPS = 800;
export function uint(value: bigint | number, size: number): Buffer {
  if (typeof value === "number" && !Number.isSafeInteger(value))
    throw new RangeError("Use bigint for amounts outside the safe integer range");
  let n = BigInt(value);
  if (n < 0n || n >= 1n << BigInt(8 * size))
    throw new RangeError("Integer out of range");
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i++) {
    out[i] = Number(n & 255n);
    n >>= 8n;
  }
  return out;
}
function read(d: Buffer, at: number, size: number): bigint {
  if (at < 0 || at + size > d.length) throw new Error("Truncated account");
  let n = 0n;
  for (let i = size - 1; i >= 0; i--) n = (n << 8n) | BigInt(d[at + i]);
  return n;
}
const pda = (...seeds: Buffer[]) =>
  PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
export const configAddress = () => pda(Buffer.from("config-v1"));
const PROTOCOL_CONFIG_DISCRIMINATOR = Buffer.from([41,94,3,73,88,92,200,85]);
/** Treasury and operator only: pauses are per pool (`setPoolStatus`). */
export type ProtocolConfigState = {
  feeRecipient: PublicKey;
  operatorAuthority: PublicKey;
  version: number;
};
export function decodeConfig(d: Buffer): ProtocolConfigState {
  if (d.length !== 74 || !d.subarray(0, 8).equals(PROTOCOL_CONFIG_DISCRIMINATOR))
    throw new Error("Invalid ProtocolConfig account");
  return {feeRecipient:new PublicKey(d.subarray(8,40)),version:Number(read(d,40,2)),
    operatorAuthority:new PublicKey(d.subarray(42,74))};
}
/** Canonical loader-owned account holding Magpi's live governance authority. */
export function programDataAddress(): PublicKey {
  return PublicKey.findProgramAddressSync([PROGRAM_ID.toBuffer()],new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0];
}
export * from "./atomic-transaction.js";
export * from "./v1.js";
export * from "./market.js";
export * from "./strategy.js";
export * from "./state.js";
export {planOwnerExit,type ExitPlan,type ExitTokenContexts} from "./exit.js";
export {ENTRY_FLOOR,entryFloor,freshShareShifts,sourceFractionKeepingFloor} from './entry-floor.js';
export * from "./rent.js";
export * from "./page-allocation.js";
export * from './management.js';
export * from './funding-tax.js';
export {claimInstruction,claimInstruction as claimSwapFee,claimSwapFeeSide,claimMaxima,claimPages,type ClaimSide} from './claims.js';
export * from './token-badge.js';

export {initializePosition,addLiquidity,addLiquidityByDistribution,prepareAddLiquidity,refreshAddLiquidityRequest,planDepositDistribution,type DepositDistribution,removeLiquidity,type LpAsset,type LpPositionContext,type RemoveLiquidityPlan} from './lp-lifecycle.js';

export {planOwnerExit as withdrawAndClosePosition} from './exit.js';
export {moveFromSnapshot as moveLiquidity} from './market.js';

export * from "./creation.js";
export * from "./token-hooks.js";

export * from "./sync.js";

export * from './agent-diagnostics.js';
export * from './agent-plan.js';
export * from './compound.js';
export * from './events.js';

export {growBinPageCapacity,pageGrowthStages,planAtomicLiquidityPageCapacity} from './page-capacity.js';
export {initializeBinPage,pageCreationStages,pageAccountSize,emptyBinPage,marketIdentity,type MarketIdentity,grownBinPage,resizedPosition,planExactPageStorage,planExactPositionRows,planExactPositionStorage,
 PAGE_HEADER_BYTES,PAGE_SLOT_BYTES,POSITION_HEADER_BYTES,POSITION_ROW_BYTES,MAX_PAGE_SLOTS,MAX_POSITION_ROWS,MAX_ACCOUNT_DATA_INCREASE,MAX_INITIAL_PAGE_SLOTS,MAX_PAGE_GROWTH_SLOTS,MAX_INITIAL_POSITION_ROWS,MAX_POSITION_GROWTH_ROWS,
 type PageSnapshot,type PageStage,type ExactPagePlan} from './exact-storage.js';
export {planOpenPosition,planDeposit,planMove,planRecentre,planPartialWithdraw,planCompound,planSettleFees,planLaunch,type PreviewContext} from './rent-minimal.js';
export {estimateExitComputeUnits,EXIT_COMPUTE_COSTS} from './exit.js';
