// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Rent preparation for owner-authorized application CPI.
 * The sponsor funds the canonical target, never the data-bearing owner PDA.
 * Keep fundingInstructions and the authorized ownerInstruction in ONE transaction.
 * This module neither grants delegation nor redirects eventual rent refunds. */
import {PublicKey,SystemProgram,TransactionInstruction} from '@solana/web3.js';
import {PROGRAM_ID} from './index.js';
import {positionAddress,buildMagpiInstruction} from './market.js';
export type RentAccount={key:PublicKey;owner:PublicKey;data:Buffer;lamports:bigint;executable:boolean};
export type RentOperation={kind:'open'|'grow';positionId:bigint;capacity:number};
export type RentPreparation={target:PublicKey;bytes:number;topUpLamports:bigint;fundingInstructions:TransactionInstruction[];ownerInstruction:TransactionInstruction;rentRefundRecipient:PublicKey};
const atom=(n:bigint)=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
/** Authenticate a position allocation snapshot before planning resumable growth. */
export function positionAllocationCapacity(a:RentAccount,market:PublicKey,owner:PublicKey,positionId:bigint):number {
 if(!atom(positionId))throw Error('Invalid position identity');
 const id=Buffer.alloc(8);id.writeBigUInt64LE(positionId);
 const [,bump]=PublicKey.findProgramAddressSync([Buffer.from('magpi-position-v1'),market.toBuffer(),owner.toBuffer(),id],PROGRAM_ID);
 if(!atom(positionId)||!a.key.equals(positionAddress(market,owner,positionId))||!atom(a.lamports)||a.executable
   ||!a.owner.equals(PROGRAM_ID)||a.data.length<216||!a.data.subarray(0,8).equals(Buffer.from('MGPIPS01'))
   ||!a.data.subarray(8,40).equals(owner.toBuffer())||!a.data.subarray(40,72).equals(market.toBuffer())||a.data.readBigUInt64LE(72)!==positionId
   ||a.data.readUInt16LE(82)>2048||a.data.readUInt16LE(80)>a.data.readUInt16LE(82)||a.data.length!==216+92*a.data.readUInt16LE(82)
   ||a.data[132]!==bump||a.data.subarray(133,136).some(n=>n!==0)||a.data.subarray(152,216).some(n=>n!==0))throw Error('Invalid position allocation snapshot');
 return a.data.readUInt16LE(82);
}
/** Absolute target is a planning convenience: growth signs target minus the
 * authenticated snapshot capacity. Re-read after other resizes; native applies
 * that delta to execution-time capacity, with no signed absolute target guard. */
export function planRentPreparation(p:{payer:PublicKey;owner:PublicKey;market:PublicKey;operation:RentOperation;existing:RentAccount|null;rentQuote:{bytes:number;lamports:bigint};maximumTopUpLamports:bigint}):RentPreparation {
 const op=p.operation;
 if(!['open','grow'].includes(op.kind))throw Error('Invalid rent operation');
 if(!atom(op.positionId)||!Number.isInteger(op.capacity)||op.capacity<0||op.capacity>2048)throw Error('Invalid position rent capacity');
 const bytes=216+92*op.capacity;
 const target=positionAddress(p.market,p.owner,op.positionId);
 const a=p.existing;
 if(p.payer.equals(target)||!atom(p.maximumTopUpLamports)||p.rentQuote.bytes!==bytes||!atom(p.rentQuote.lamports)||p.rentQuote.lamports===0n)throw Error('Invalid rent quote or sponsor budget');
 if(a&&(!a.key.equals(target)||!atom(a.lamports)||a.executable))throw Error('Invalid rent target snapshot');
 if(op.kind==='grow'){
  if(!a)throw Error('Missing growth snapshot');
  positionAllocationCapacity(a,p.market,p.owner,op.positionId);
  if(bytes<a.data.length||bytes-a.data.length>10240)throw Error('Invalid allocation increment');
 }else if(bytes>10240||(a&&(!a.owner.equals(SystemProgram.programId)||a.data.length!==0))){
  throw Error('Initialization requires an unallocated system account within the native allocation limit');
 }
 const current=a?.lamports??0n,topUpLamports=op.kind==='grow'&&bytes===a!.data.length?0n:p.rentQuote.lamports>current?p.rentQuote.lamports-current:0n;
 if(topUpLamports>p.maximumTopUpLamports)throw Error('Rent top-up exceeds sponsor budget');
 const fundingInstructions=topUpLamports===0n?[]:[SystemProgram.transfer({fromPubkey:p.payer,toPubkey:target,lamports:topUpLamports})];
 const common={owner:p.owner,...(op.kind==='open'?{pool:p.market}:{}),system_program:SystemProgram.programId};
 const ownerInstruction=op.kind==='open'?buildMagpiInstruction('open_position',{...common,position:target},{position_id:op.positionId,bin_capacity:op.capacity}):resizePositionCapacity(p.owner,target,op.capacity-positionAllocationCapacity(a!,p.market,p.owner,op.positionId),p.owner);
 return {target,bytes,topUpLamports,fundingInstructions,ownerInstruction,rentRefundRecipient:p.owner};
}

/** Preferred application path: use separate owner and rent payer accounts in
 * one native instruction. The payer may be the keeper, wallet or an authenticated
 * fuel PDA signed by the application. Snapshot estimates do not authorize anyone.
 * Native close-to operations let the signing owner choose the refund recipient. */
export function planPaidRent(p:Parameters<typeof planRentPreparation>[0]) {
 const estimate=planRentPreparation(p),op=p.operation;
 const common={owner:p.owner,payer:p.payer,...(op.kind==='open'?{pool:p.market}:{}),system_program:SystemProgram.programId};
 const ownerInstruction=op.kind==='open'?buildMagpiInstruction('initialize_position',{...common,position:estimate.target},{position_id:op.positionId,bin_capacity:op.capacity}):resizePositionCapacity(p.owner,estimate.target,op.capacity-positionAllocationCapacity(p.existing!,p.market,p.owner,op.positionId),p.payer);
 return {...estimate,fundingInstructions:[],ownerInstruction};
}
export function closePositionTo(owner:PublicKey,market:PublicKey,positionId:bigint,recipient:PublicKey){
 const position=positionAddress(market,owner,positionId);
 if(position.equals(recipient))throw Error('Closed account cannot receive its own rent');
 return buildMagpiInstruction('close_position',{owner,position,rent_recipient:recipient},{});
}


/** Signed delta applies to execution-time capacity, not an absolute target.
 * Positive growth requires the rent account's signature; zero/shrink do not. */
export function resizePositionCapacity(owner:PublicKey,position:PublicKey,capacityDelta:number,rentAccount:PublicKey) {
 if(!Number.isInteger(capacityDelta)||capacityDelta< -2147483648||capacityDelta>2147483647)throw Error('Invalid capacity delta');
 if(position.equals(rentAccount))throw Error('Position cannot fund or receive its own rent');
 return buildMagpiInstruction('resize_position_capacity',{owner,position,rent_account:rentAccount,system_program:SystemProgram.programId},{capacity_delta:capacityDelta});
}
/** Snapshot rent estimate only. The signed delta applies to live capacity;
 * concurrent resize changes the resulting total. Native execution revalidates
 * count, Rent and funding/refund balances. No refund minimum is signed. */
export function planPositionResize(p:{owner:PublicKey;market:PublicKey;positionId:bigint;existing:RentAccount;capacityDelta:number;rentAccount:PublicKey;oldRentQuote:{bytes:number;lamports:bigint};newRentQuote:{bytes:number;lamports:bigint}}) {
 const previousCapacity=positionAllocationCapacity(p.existing,p.market,p.owner,p.positionId);
 const instruction=resizePositionCapacity(p.owner,p.existing.key,p.capacityDelta,p.rentAccount);
 const count=p.existing.data.readUInt16LE(80),capacity=previousCapacity+p.capacityDelta,bytes=216+92*capacity;
 if(capacity<count||capacity>2048||capacity<0||bytes-p.existing.data.length>10240)throw Error('Resize must retain live rows and satisfy allocation bounds');
 if(p.oldRentQuote.bytes!==p.existing.data.length||p.newRentQuote.bytes!==bytes||!atom(p.oldRentQuote.lamports)||!atom(p.newRentQuote.lamports)||p.oldRentQuote.lamports===0n||p.newRentQuote.lamports===0n)throw Error('Invalid resize rent quotes');
 if(p.capacityDelta===0&&p.oldRentQuote.lamports!==p.newRentQuote.lamports||p.capacityDelta<0&&p.newRentQuote.lamports>p.oldRentQuote.lamports||p.capacityDelta>0&&p.newRentQuote.lamports<p.oldRentQuote.lamports)throw Error('Inconsistent resize rent quotes');
 const estimatedRefundLamports=p.capacityDelta<0?p.oldRentQuote.lamports-p.newRentQuote.lamports:0n;
 if(p.capacityDelta<0&&p.existing.lamports<p.oldRentQuote.lamports)throw Error('Position is below quoted rent minimum');
 const estimatedTopUpLamports=p.capacityDelta>0&&p.newRentQuote.lamports>p.existing.lamports?p.newRentQuote.lamports-p.existing.lamports:0n;
 return {instruction,previousCapacity,capacity,count,bytes,estimatedRefundLamports,estimatedTopUpLamports,estimatedRemainingLamports:p.existing.lamports-estimatedRefundLamports+estimatedTopUpLamports,rentAccount:p.rentAccount};
}
