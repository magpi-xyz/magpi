// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
import {rejectLegacyLiquidityParameters} from './instruction-params.js';
/** Inventory eligibility, not a new fee policy or an execution-time fallback. */
import {PublicKey} from '@solana/web3.js';
import {previewMove,type MarketAccount,type SnapshotContext,type MovePreviewRequest} from './market.js';
export type PrincipalMoveRequest=Omit<MovePreviewRequest,'compoundFees'>;
/** Classify a principal-only move. A move never fails on unallocatable
 * principal: whatever no target can take is parked as principal credit. A
 * `transfer_free` result parks nothing; `priced_entry_required` reports what
 * would be parked (a later credit->bins move or an explicit priced entry). */
export function assessPrincipalMove(
 snapshot:SnapshotContext,owner:PublicKey,position:MarketAccount,
 request:PrincipalMoveRequest,
 freshness:{snapshotSlot:bigint;currentSlot:bigint;maximumSlotAge:bigint},
){
 rejectLegacyLiquidityParameters(request);
 const u64=(v:unknown):v is bigint=>typeof v==='bigint'&&v>=0n&&v<(1n<<64n);
 if(![freshness.snapshotSlot,freshness.currentSlot,freshness.maximumSlotAge].every(u64)||freshness.currentSlot<freshness.snapshotSlot||freshness.currentSlot-freshness.snapshotSlot>freshness.maximumSlotAge)throw Error('Stale management snapshot');
 if('compoundFees' in request)throw Error('Principal selection cannot authorize compounding');
 // All original minima and ownership/backing checks are retained. Errors propagate.
 const preview=previewMove(snapshot,owner,position,{...request,compoundFees:false});
 const unallocatedBase=preview.baseParked,unallocatedQuote=preview.quoteParked;
 if(preview.baseFeesCompounded!==0n||preview.quoteFeesCompounded!==0n||preview.baseWithdrawn+preview.baseDrawn!==preview.baseMoved+unallocatedBase||preview.quoteWithdrawn+preview.quoteDrawn!==preview.quoteMoved+unallocatedQuote)throw Error('Invalid principal accounting preview');
 const common={unallocatedBase,unallocatedQuote,requiresSimulation:true as const,requiresFreshState:true as const};
 if(unallocatedBase!==0n||unallocatedQuote!==0n)return {...common,kind:'priced_entry_required' as const,reason:'unallocated_principal' as const,diagnostic:preview,instruction:null};
 if(preview.baseWithdrawn+preview.baseDrawn===0n&&preview.quoteWithdrawn+preview.quoteDrawn===0n)return {...common,kind:'no_op' as const,diagnostic:preview,instruction:null};
 return {...common,kind:'transfer_free' as const,preview};
}
