// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Packet-bounded owner exit: withdraw every row and all principal credit,
 * claim every position fee, close. No signing or sending. */
import {ComputeBudgetProgram,PublicKey,SystemProgram,Transaction,TransactionInstruction,type AccountMeta} from '@solana/web3.js';
import {claimInstruction} from './claims.js';
import {ALL,positionAddress,buildMagpiInstruction,encodeRemovalBins,decodeRemovalBins,decodeInstruction,MAGPI_IDL} from './market.js';
const SPL_TOKEN=new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const selector=(name:string)=>Buffer.from(MAGPI_IDL.instructions.find(i=>i.name===name)!.discriminator);
const REMOVE=selector('remove_liquidity'),CLAIM=selector('claim_swap_fee'),CLOSE=selector('close_position');
/** operationInstructions can be passed to the V1 builder as one atomic plan;
 * its independent size/CU/runtime checks still apply. Legacy groups may stage. */
export type ExitPlan = {operationInstructions:TransactionInstruction[];transactions:TransactionInstruction[][];legacyBytes:number[];computeUnitLimits:number[];feePayer:PublicKey;requiredSigners:PublicKey[][];signatureFeesLamports:bigint};
/** Resolve contexts for each exact gross payout when hooks depend on transfer
 * amounts or changing account data. The common tokenContext is only a fallback
 * for operations whose account sections are reusable. Supplying per-segment
 * arrays fixes segments at `maxSegmentRows` rows (default 64) so their count is
 * predictable. */
export type ExitTokenContexts={redemptions?:AccountMeta[][];positionFees?:AccountMeta[]};
/** OPT-IN, UNQUALIFIED exit compute estimate (`computeLimit: 'estimate'`). The
 * default exit limit stays 1.4M. Inputs: withdraw 1 row 20,490 / 64 rows 95,966
 * and close 1,945; a per-held-row
 * index cost fitted to earlier measurements; a
 * per-supplied-page authentication cost (create_program_address per page, about 1.5-2k CU); and a transfer-bearing
 * claim (a measured 1-bin claim cost 23,619, not the 9,997 empty claim). Not
 * measured on the current build: a native LiteSVM grid (rows x pages) must qualify it
 * before it can become the default. Under 'estimate', Token-2022 and token-context
 * exits keep 1.4M; an explicit numeric computeLimit is always honoured.
 * Measured on mainnet 2026-11-08 (simulation against the deployed program,
 * classic SPL, one page, zero-credit claim and close included, default plan):
 * 25 rows 58,689 CU (645 wire bytes); 73 rows 148,681 CU (723 bytes); slope about
 * 1,875 CU per row, intercept about 11,800. These are two points on one page, not
 * the grid. Against them the constants here are off in shape: the effective
 * per-row cost in a full exit (removePerRow + perHeldRow = 1,448) is about 23%
 * low, while the fixed part (about 48,000 with the fee-bearing claim) is high.
 * The 1.3x + 20k margin still covers both points (127,973 and 269,733 CU). */
export const EXIT_COMPUTE_COSTS=Object.freeze({removeBase:20_490,removePerRow:1_198,perHeldRow:250,perPage:2_000,claim:23_619,close:1_945,marginNumerator:13,marginDenominator:10,marginFixed:20_000});
/** CU estimate for one exit transaction: each removal segment costs
 * removeBase + removePerRow x (rows - 1) + perHeldRow x heldRows + perPage x pages,
 * plus claim and close when present; the limit is ceil(1.3 x estimate) + 20,000,
 * capped at 1.4M. Unqualified: see EXIT_COMPUTE_COSTS. */
export function estimateExitComputeUnits(p:{removalSegments:number[];heldRows:number;pages:number;claim:boolean;close:boolean}):number{
 const c=EXIT_COMPUTE_COSTS;
 const units=p.removalSegments.reduce((n,rows)=>n+c.removeBase+c.removePerRow*Math.max(0,rows-1)+c.perHeldRow*p.heldRows+c.perPage*p.pages,0)+(p.claim?c.claim:0)+(p.close?c.close:0);
 return Math.min(1_400_000,Math.ceil(units*c.marginNumerator/c.marginDenominator)+c.marginFixed);
}
/** `principalCredit` is the position's live principal-credit balance (see
 * decodePosition). The first withdrawal draws all of it; with no rows
 * it must be nonzero, since native rejects a withdrawal that pays nothing. */
export function planOwnerExit(p:{owner:PublicKey;feePayer?:PublicKey;rentRecipient?:PublicKey;market:PublicKey;baseVault:PublicKey;quoteVault:PublicKey;userBase:PublicKey;userQuote:PublicKey;positionId:bigint;rows:{id:number;shares:bigint}[];principalCredit?:{base:bigint;quote:bigint};pages:PublicKey[];minimumBase:bigint;minimumQuote:bigint;redemptionMinimums?:{base:bigint;quote:bigint}[];baseTokenProgram:PublicKey;quoteTokenProgram:PublicKey;tokenContext?:AccountMeta[];tokenContexts?:ExitTokenContexts;
 /** Default 1,400,000 per transaction. 'estimate' opts in to the unqualified
  * estimateExitComputeUnits (ignored, i.e. 1.4M, for Token-2022 or token contexts). */
 computeLimit?:number|'estimate';
 /** Largest removal segment. Default 64: the largest removal measured natively
  * for compute and heap (moves already hit a heap limit near 300 bins). Within
  * the cap, segments are as large as one packet allows. Raise it only after
  * qualifying larger removals. With per-segment arrays, segments are exactly
  * this size. */
 maxSegmentRows?:number;
 /** Default true. Removal settles bin fees into position credit before close,
  * so a zero fee credit in a pre-exit snapshot does not prove the claim is
  * unnecessary; pass false only when a post-removal preview shows zero whole
  * fee credit. If credit remains, close rejects and the transaction rolls back. */
 includeClaim?:boolean}):ExitPlan {
 // Sponsorship pays network fees only. Native ownership and the close refund
 // use owner unless rentRecipient is explicitly set; no keeper authority is granted.
 const feePayer=p.feePayer??p.owner;
 const position=positionAddress(p.market,p.owner,p.positionId);
 if(p.rentRecipient?.equals(position))throw Error('Closed position cannot receive its own rent');
 if('tokenProgram' in p)throw Error('Use explicit baseTokenProgram and quoteTokenProgram');
 const common={owner:p.owner,pool:p.market,base_vault:p.baseVault,quote_vault:p.quoteVault,user_base_token_account:p.userBase,user_quote_token_account:p.userQuote,base_token_program:p.baseTokenProgram,quote_token_program:p.quoteTokenProgram};
 const pages=p.pages.map(pubkey=>({pubkey,isSigner:false,isWritable:true}));
 if(p.rows.length>2048||p.rows.some((r,i)=>i>0&&r.id<=p.rows[i-1].id))throw Error('Exit bins must be unique, sorted and within position capacity');
 const credit=p.principalCredit;
 if(credit!==undefined&&(credit===null||typeof credit!=='object'||![credit.base,credit.quote].every(n=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n))))throw Error('Invalid principal credit balance');
 // No rows: one credit-only withdrawal when credit remains, none otherwise (a
 // withdrawal that pays nothing rejects natively). With rows, the first
 // segment also drains all credit (a draw of an empty balance is a no-op).
 const creditOnly=!p.rows.length&&!!credit&&(credit.base!==0n||credit.quote!==0n);
 const perSegment=p.redemptionMinimums!==undefined||p.tokenContexts?.redemptions!==undefined;
 const cap=p.maxSegmentRows??64;
 if(!Number.isInteger(cap)||cap<1||cap>2048)throw Error('Invalid exit segment size');
 const fixedRows=perSegment?cap:undefined;
 const includeClaim=p.includeClaim??true,requested=p.computeLimit??1_400_000;
 if(requested!=='estimate'&&(!Number.isInteger(requested)||requested<1||requested>1_400_000))throw Error('Invalid exit compute limit');
 const token2022=[p.baseTokenProgram,p.quoteTokenProgram].some(k=>!k.equals(SPL_TOKEN));
 const hooks=token2022||!!(p.tokenContext?.length||p.tokenContexts?.redemptions?.some(c=>c.length)||p.tokenContexts?.positionFees?.length);
 const limit=requested==='estimate'?(hooks?1_400_000:undefined):requested;
 const unitsFor=(ixs:TransactionInstruction[])=>limit??estimateExitComputeUnits({heldRows:p.rows.length,pages:p.pages.length,
  removalSegments:ixs.filter(ix=>ix.data.subarray(0,8).equals(REMOVE)).map(ix=>decodeRemovalBins(Buffer.from(decodeInstruction(ix.data).args.removal_bins as Uint8Array)).length),
  claim:ixs.some(ix=>ix.data.subarray(0,8).equals(CLAIM)),close:ixs.some(ix=>ix.data.subarray(0,8).equals(CLOSE))});
 const budget=(ixs:TransactionInstruction[])=>ComputeBudgetProgram.setComputeUnitLimit({units:unitsFor(ixs)});
 const bytes=(instructions:TransactionInstruction[])=>new Transaction({feePayer,recentBlockhash:PublicKey.default.toBase58()}).add(budget(instructions),...instructions).serialize({requireAllSignatures:false,verifySignatures:false}).length;
 // The packet always binds; the compute estimate binds only when it sizes the limit.
 const fits=(ixs:TransactionInstruction[])=>{try{return bytes(ixs)<=1232&&(limit!==undefined||unitsFor(ixs)<1_400_000);}catch{return false;}};
 const finishFor=()=>[...(includeClaim?[positionClaim()]:[]),close];
 const close=p.rentRecipient?buildMagpiInstruction('close_position',{owner:p.owner,position,rent_recipient:p.rentRecipient},{}):buildMagpiInstruction('close_position_to_owner',{owner:p.owner,position,system_program:SystemProgram.programId},{});
 // Retired explicit receipt constraints must not silently disappear.
 if('positionFeeMinimums' in p)throw Error('Claim receipt minima are no longer supported');
 const positionContext=p.tokenContexts?.positionFees??p.tokenContext;
 const positionClaim=()=>claimInstruction({accounts:{...common,position},ids:[],remainingAccounts:positionContext});
 const removal=(rows:{id:number;shares:bigint}[],i:number,minimum={base:0n,quote:0n})=>buildMagpiInstruction('remove_liquidity',{...common,position,},{removal_bins:encodeRemovalBins(rows),principal_credit_base:i===0?ALL:0n,principal_credit_quote:i===0?ALL:0n,min_base_amount:minimum.base,min_quote_amount:minimum.quote},[...(p.tokenContexts?.redemptions?.[i]??p.tokenContext??[]),...pages]);
 // Segments: fixed size with per-segment arrays; otherwise the largest (up to
 // the cap) that one packet allows, keeping the final segment with the finish
 // group whenever both fit. A single segment carries the aggregate minima.
 let chunks:{id:number;shares:bigint}[][];
 if(!p.rows.length)chunks=creditOnly?[[]]:[];
 else if(fixedRows!==undefined)chunks=Array.from({length:Math.ceil(p.rows.length/fixedRows)},(_,i)=>p.rows.slice(i*fixedRows,(i+1)*fixedRows));
 else{
  chunks=[];let start=0;
  const largest=(from:number,withFinish:boolean)=>{let lo=0,hi=Math.min(cap,p.rows.length-from);while(lo<hi){const mid=Math.ceil((lo+hi+1)/2);const ix=removal(p.rows.slice(from,from+mid),chunks.length,{base:p.minimumBase,quote:p.minimumQuote});if(fits(withFinish?[ix,...finishFor()]:[ix]))lo=mid;else hi=mid-1;}return lo;};
  while(start<p.rows.length){
   const rest=p.rows.length-start;
   if(largest(start,true)>=rest){chunks.push(p.rows.slice(start));break;}
   const n=largest(start,false);if(!n)throw Error('Exit group requires versioned transport or fewer touched accounts');
   chunks.push(p.rows.slice(start,start+n));start+=n;
  }
 }
 if(p.tokenContexts?.redemptions!==undefined&&(!Array.isArray(p.tokenContexts.redemptions)||p.tokenContexts.redemptions.length!==chunks.length||Array.from(p.tokenContexts.redemptions).some(c=>!Array.isArray(c))))throw Error('Provide a token context for each redemption segment');
 const valid=(n:bigint)=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
 const minBase=p.minimumBase,minQuote=p.minimumQuote;
 if(!valid(minBase)||!valid(minQuote))throw Error('Invalid aggregate exit minima');
 const minima=p.redemptionMinimums??(chunks.length===1?[{base:minBase,quote:minQuote}]:chunks.map(()=>({base:0n,quote:0n})));
 if(minima.length!==chunks.length||minima.some(m=>!valid(m.base)||!valid(m.quote))
   ||minima.reduce((n,m)=>n+m.base,0n)<minBase||minima.reduce((n,m)=>n+m.quote,0n)<minQuote)throw Error('Provide per-segment minima covering the aggregate exit minima');
 const redeems=chunks.map((rows,i)=>removal(rows,i,minima[i]));
 // Native close rejects any remaining shares or whole fees. Sub-atom fee
 // fractions are relinquished by the signing owner.
 const finish:TransactionInstruction[]=finishFor();
 // Preserve instruction order and every segment minimum. Prefer one atomic
 // envelope; if packet size forces staging, finish remains one atomic group.
 // Earlier transactions can have committed if a later one fails: never describe
 // the entire staged plan as atomic or drop the remaining ownership/fees.
 const groups:TransactionInstruction[][]=[];let current:TransactionInstruction[]=[];
 for(const group of [...redeems.map(i=>[i]),finish]){
   if(!fits(group))throw Error('Exit group requires versioned transport or fewer touched accounts');
   if(current.length&&!fits([...current,...group])){groups.push(current);current=[];}
   current.push(...group);
 }
 if(current.length)groups.push(current);
 const transactions=groups.map(ixs=>[budget(ixs),...ixs]);
 const legacyBytes=transactions.map(ixs=>bytes(ixs.slice(1)));
 const computeUnitLimits=groups.map(unitsFor);
 if(legacyBytes.some(n=>n>1232))throw new Error('Owner exit requires smaller redemption batches or versioned transport');
 const requiredSigners=transactions.map(instructions=>{
  const message=new Transaction({feePayer,recentBlockhash:PublicKey.default.toBase58()}).add(...instructions).compileMessage();
  return message.accountKeys.slice(0,message.header.numRequiredSignatures);
 });
 // Base signature charge only; excludes priority fees, rent and landing costs.
 const signatureFeesLamports=requiredSigners.reduce((n,signers)=>n+BigInt(signers.length)*5000n,0n);
 return {operationInstructions:[...redeems,...finish],transactions,legacyBytes,computeUnitLimits,feePayer,requiredSigners,signatureFeesLamports};
}
