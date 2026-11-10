// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Permissionless, unsigned market creation. No preset or operator feePolicy required. */
import {createHash} from 'node:crypto';
import {rejectLegacyParameterNames} from './instruction-params.js';
import {Connection, PublicKey, SystemProgram} from '@solana/web3.js';
import {PROGRAM_ID} from './index.js';
import {anchorAdmissionLimits, priceQ64,  marketAddress,
  vaultAddress, buildMagpiInstruction, encodePolicy,
 inspectMintAdmission, inspectCreationTerms, type Policy, type MarketAccount} from './market.js';

export type CreationFailure = 'parameters'|'mint'|'badge'|'anchor'|'paused'|'duplicate'|'account'|'initialFunding';
export class CreationError extends Error {
 constructor(readonly code:CreationFailure, message:string, options?:ErrorOptions){super(message,options);this.name='CreationError';}
}
import {tokenBadgeAddress} from "./token-badge.js";
export {tokenBadgeAddress} from "./token-badge.js";
/** Creation terms: binStepBps is grid spacing; minFeeRatePpb uses 1e9 = 100%. */
export type CreatePoolRequest = {
 /** Initial bin in canonical base/quote orientation; not part of pool identity. */
 initialActiveBinId:number;
 payer:PublicKey; mintA:PublicKey; mintB:PublicKey; binStepBps:number; minFeeRatePpb:number; feePolicy:Policy;
 /** Anchor-Adaptive: the pair's 8-account swap context, anchor PDA first. The
  * pair's first market admits the anchor and also needs the launch witnesses
  * (DBC config and launch, or LaunchLab launch); later markets still pass all
  * eight accounts so native creation can authenticate the live source fee. */
 anchor?:{accounts:PublicKey[];revision:bigint;admissionProof?:PublicKey[]};
 /** Gross amounts follow mintA/mintB; valuation uses initialActiveBinId.
  * This checks proposed capital, not deposit execution or allocation feasibility. */
 initial?:{grossA:bigint;grossB:bigint};
 minContextSlot?:number;
};
const CLOCK=new PublicKey('SysvarC1ock11111111111111111111111111111111');
const SYSVAR=new PublicKey('Sysvar1111111111111111111111111111111111111');
const badgeDiscriminator=createHash('sha256').update('account:TokenBadge').digest().subarray(0,8);
/** Authenticate an issuer-risk approval. A badge never substitutes for mint parsing. */
export function validateTokenBadge(a:MarketAccount,mint:PublicKey):void {
 if(!a.key.equals(tokenBadgeAddress(mint))||!a.owner.equals(PROGRAM_ID)||a.data.length!==40||!a.data.subarray(0,8).equals(badgeDiscriminator)||!a.data.subarray(8).equals(mint.toBuffer()))throw new CreationError('badge','Invalid issuer-risk badge');
}
function checked<T>(code:CreationFailure,message:string,run:()=>T):T {
 try{return run();}catch(cause){throw new CreationError(code,message,{cause});}
}
/** Read one coherent confirmed bank and construct an unsigned instruction.
 * Approval/state can change after observation; simulate the complete transaction
 * before signing. Native admission is authoritative at execution time. */
export async function preflightCreation(connection:Pick<Connection,'getMultipleAccountsInfoAndContext'>,request:CreatePoolRequest){
 rejectLegacyParameterNames(request,["step","minimum","policy"]);
 // Copy mutable caller inputs before the RPC await.
 const r={...request,feePolicy:{...request.feePolicy},initial:request.initial?{...request.initial}:undefined,
  anchor:request.anchor?{...request.anchor,accounts:[...request.anchor.accounts],admissionProof:[...request.anchor.admissionProof??[]]}:undefined};
 if(r.initial)rejectLegacyParameterNames(r.initial,["activeId"]);
 checked('parameters','Invalid initial active bin',()=>priceQ64(r.initialActiveBinId,r.binStepBps));
 const reversed=Buffer.compare(r.mintA.toBuffer(),r.mintB.toBuffer())>0;
 const [base,quote]=reversed?[r.mintB,r.mintA]:[r.mintA,r.mintB];
 checked('parameters','Invalid market parameters',()=>inspectCreationTerms(base,quote,r.binStepBps,r.minFeeRatePpb,r.feePolicy));
 if((r.feePolicy.kind==='anchorAdaptive')!==Boolean(r.anchor)||r.anchor&&(r.anchor.accounts.length!==8||r.anchor.admissionProof!.length>2))
  throw new CreationError('anchor','Anchor feePolicy requires its eight-account context; Regime requires none');
 const market=marketAddress(base,quote,r.binStepBps,r.minFeeRatePpb,r.feePolicy);
 const badges=[tokenBadgeAddress(base),tokenBadgeAddress(quote)];
 const keys=[CLOCK,base,quote,...badges,market,...(r.anchor?.accounts??[]),...(r.anchor?.admissionProof??[])];
 const bank=await connection.getMultipleAccountsInfoAndContext(keys,{commitment:'confirmed',minContextSlot:r.minContextSlot});
 if(bank.value.length!==keys.length||bank.context.slot<(r.minContextSlot??0))throw new CreationError('account','Invalid or older account observation');
 const at=(i:number)=>{const a=bank.value[i];if(!a||a.executable)throw new CreationError('account',`Missing or executable account: ${keys[i]}`);return {key:keys[i],owner:a.owner,data:a.data};};
 const existing=bank.value[5];
 if(existing&&(existing.executable||!existing.owner.equals(SystemProgram.programId)||existing.data.length!==0))throw new CreationError('duplicate','This market already exists');
 const clock=at(0);
 if(!clock.owner.equals(SYSVAR)||clock.data.length!==40)throw new CreationError('account','Invalid Clock sysvar');
 const epoch=clock.data.readBigUInt64LE(16),timestamp=clock.data.readBigInt64LE(32);
 const gross=r.initial?(reversed?[r.initial.grossB,r.initial.grossA]:[r.initial.grossA,r.initial.grossB]):[0n,0n];
 if(gross.some(n=>n<0n||n>0xffff_ffff_ffff_ffffn))throw new CreationError('initialFunding','Initial amounts must be u64 atoms');
 const mints=[1,2].map((i,n)=>checked('mint',`Unsupported mint: ${keys[i]}`,()=>inspectMintAdmission(at(i),epoch,gross[n])));
 const requiredBadges:PublicKey[]=[];
 for(let i=0;i<2;i++)if(mints[i].requiresBadge){
  checked('badge',`Missing or invalid issuer-risk badge for ${keys[1+i]}`,()=>{
   const a=at(3+i);
   validateTokenBadge(a,keys[1+i]);
  });requiredBadges.push(badges[i]);
 }
 const warnings: {code:string;message:string}[]=[];
 // Creation authenticates the live source even when the anchor is already admitted.
 const record=r.anchor?bank.value[6]:null,admitsAnchor=Boolean(r.anchor)&&!record?.owner.equals(PROGRAM_ID);
 if(r.anchor){
  const expected=PublicKey.findProgramAddressSync([Buffer.from('magpi-anchor-v1'),base.toBuffer(),quote.toBuffer()],PROGRAM_ID)[0];
  if(!r.anchor.accounts[0].equals(expected)||record?.executable||
     (admitsAnchor&&record&&(!record.owner.equals(SystemProgram.programId)||record.data.length!==0)))
   throw new CreationError('anchor','Invalid pair anchor account');
 }
 if(r.anchor&&!admitsAnchor){
  const d=record!.data;
  const discriminator=createHash('sha256').update('account:Anchor').digest().subarray(0,8);
  if(d.length!==165||!d.subarray(0,8).equals(discriminator))throw new CreationError('anchor','Invalid pair anchor record');
  if(r.anchor.admissionProof!.length)throw new CreationError('anchor','The pair anchor is already admitted; omit launch witnesses');
  if(!d.subarray(8,40).equals(base.toBuffer())||!d.subarray(40,72).equals(quote.toBuffer())||d[161]!==1)throw new CreationError('anchor','The pair anchor is disabled or does not match this pair');
 }
 const edge=r.feePolicy.kind==='anchorAdaptive'?r.feePolicy.edgeBps:0;
 let anchorLimits:ReturnType<typeof anchorAdmissionLimits>|undefined;
 if(r.anchor){
  const views=()=>keys.slice(6).map((key,i)=>i===0&&admitsAnchor?{key,owner:SystemProgram.programId,data:Buffer.alloc(0)}:at(6+i));
  try{anchorLimits=anchorAdmissionLimits(views(),base,quote,timestamp,r.anchor.revision,epoch);}
  catch(cause){
   throw new CreationError('anchor','Creation requires a readable authenticated anchor source',{cause});
  }
  if(edge>anchorLimits.maximumEdgeBps)throw new CreationError('anchor','Anchor edge exceeds its fee ceiling');
  // A DBC launch needs only a small permanent lock.
  if(admitsAnchor?r.anchor.admissionProof!.length===2:record!.data[160]===3)
   warnings.push({code:'thinAnchorRisk',message:'This DBC launch anchor may hold little permanently locked liquidity, so its price can be cheap to move. Anchor quality is the LP\'s risk.'});
 }
 const capital=r.initial?checked('initialFunding','Invalid initial price or capital',()=>inspectCreationTerms(base,quote,r.binStepBps,r.minFeeRatePpb,r.feePolicy,{activeId:r.initialActiveBinId,baseNet:mints[0].net,quoteNet:mints[1].net}).initial):undefined;
 for(const [i,mint] of mints.entries()) {
  const side=i===0?'Base':'Quote';
  if(mint.nonTransferable)warnings.push({code:'nonTransferable',message:`${side} mint is nontransferable. Badge approval permits creation, not transfers.`});
  if(mint.paused)warnings.push({code:'pausedMint',message:`${side} mint is currently paused by its issuer.`});
  if(mint.defaultFrozen)warnings.push({code:'defaultFrozen',message:`${side} vault will start frozen and needs issuer thawing before transfers.`});
  if(mint.activeHook)warnings.push({code:'activeHook',message:`${side} transfers require hook accounts and callback acceptance. Resolve exact transfer amounts and simulate.`});
 }
 const instruction=buildMagpiInstruction('initialize_pool',{
  payer:r.payer,base_mint:base,quote_mint:quote,pool:market,
  base_vault:vaultAddress(market,base),quote_vault:vaultAddress(market,quote),
  base_token_program:at(1).owner,quote_token_program:at(2).owner,system_program:SystemProgram.programId,
 },{args:{initial_active_bin_id:r.initialActiveBinId,bin_step_bps:r.binStepBps,min_fee_rate_ppb:r.minFeeRatePpb,fee_policy:encodePolicy(r.feePolicy,r.minFeeRatePpb)}},[
  ...(r.anchor?(admitsAnchor?[...r.anchor.accounts,...r.anchor.admissionProof!]:r.anchor.accounts).map((pubkey,i)=>({pubkey,isSigner:false,isWritable:i===0&&admitsAnchor})):[]),
  ...requiredBadges.map(pubkey=>({pubkey,isSigner:false,isWritable:false})),
 ]);
 return {instruction,market,baseMint:base,quoteMint:quote,reversed,observedSlot:bank.context.slot,epoch,
  requiredBadges,mints,anchorLimits,admitsAnchor,initial:capital,warnings};
}
