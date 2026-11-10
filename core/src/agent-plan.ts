// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Inspection of supplied instructions, not account authentication or simulation. */
import type {TransactionInstruction} from '@solana/web3.js';
import {MAGPI_IDL,decodeInstruction} from './market.js';

type InstructionName=typeof MAGPI_IDL.instructions[number]['name'];
const descriptions:Record<InstructionName,string>={
 initialize_global_config:'Initialize protocol settings under the live program upgrade authority; supply treasury and operator.',
 update_global_config:'Update selected protocol settings under the live program upgrade authority; omitted options preserve stored values.',
 initialize_pool:'Create an immutable market; first Anchor market also admits its source.',
 resize_position_capacity:'Apply signed capacity delta to the live authenticated position; positive requires rent-account funding signature, negative refunds Rent size difference, zero is a no-op. Preserves all live rows and credits.',
 initialize_position:'Open position storage with an explicit row count (at most 108 at creation; grow in the same transaction); payer may differ from owner; rent refundable by shrink or close.',
 initialize_bin_page:'Allocate shared bin-page storage with an explicit slot count (at most 71 at creation; grow in the same transaction). Page rent is never refunded.',
 grow_bin_page_capacity:'Grow authenticated shared bin-page storage by an exact slot increment (at most 74); pool identity and immutable bin step come from its header, with no pool account. Page rent is never refunded.',
 compound_fees:'Reinvest live selected and retained fee credit over weighted target bins; unplaced credit stays claimable; no principal burn or token transfers.',
 add_liquidity:'Deposit up to the token budgets over weighted target bins; the live active bin decides each bin\'s asset; no automatic conversion.',
 move_liquidity:'Reallocate owned liquidity and principal credit over weighted target bins; compound only as requested; leftovers park as principal credit; never transfers tokens.',
 remove_liquidity:'Withdraw principal shares and principal credit; accrued position fees are claimed separately.',
 claim_swap_fee:'Claim LP fees up to per-asset maxima under current token transfer rules.',
 close_position:'Close authenticated empty position and return rent without a pool account; relinquishes sub-atom fee remainders.',
 sync_active_bin:'Move cursor only across bins a swap in that direction would not fill (up across bids, down across asks); target price is caller supplied.',
 record_event:'Settlement record written by the program\'s own self-CPI; never submitted by a client.',
 swap:'Exact-input trade: complete execution or rollback, subject to signed minimum output.',
 set_pool_status:'Update selected market swap/deposit flags; omitted flags retain their live values.',
 set_anchor_status:'Set shared pair-anchor status and increment its revision; multisig operators manage proposal ordering.',
 initialize_token_badge:'Assigned operator approves mint admission; permissioned and not a guarantee of future transfers.',
 close_token_badge:'Assigned operator revokes badge admission and receives rent; existing positions do not require it.',
 collect_protocol_fees:'Collect up to each explicit asset maximum to the configured recipient; zero skips that asset, both zero is an authenticated no-op. Not an LP fee claim.',
};
export type AgentJson = null|boolean|string|number|AgentJson[]|{[key:string]:AgentJson};
/** Convert SDK intents to JSON without losing integer precision. No unit conversion. */
export function toAgentJson(value:unknown):AgentJson {
 if(typeof value==='bigint')return value.toString();
 if(Buffer.isBuffer(value))return {encoding:'base64',bytes:value.toString('base64')};
 if(value===null||typeof value==='string'||typeof value==='boolean')return value;
 if(typeof value==='number'){if(!Number.isSafeInteger(value))throw Error('Unsafe summary integer');return value;}
 if(Array.isArray(value))return value.map(toAgentJson);
 if(value&&typeof value==='object'){
  if('toBase58' in value&&typeof value.toBase58==='function')return value.toBase58();
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,toAgentJson(v)]));
 }
 throw Error('Unsupported summary value');
}
/** Exact decoded wire arguments: integers are decimal strings, amounts are raw
 * atoms/shares (not human units), fee rates retain their native scale. Compact
 * bins/policy bytes stay explicitly encoded; use existing intent previews for
 * their economic interpretation. External wrappers are opaque, never guessed. */
export function summarizeMagpiInstructions(instructions:readonly TransactionInstruction[]) {
 return instructions.map((ix,index)=>{
  const common={index,programId:ix.programId.toBase58(),
   requiredSigners:[...new Set(ix.keys.filter(k=>k.isSigner).map(k=>k.pubkey.toBase58()))],
   accounts:ix.keys.map(k=>({address:k.pubkey.toBase58(),writable:k.isWritable,signer:k.isSigner})),
   dataBase64:ix.data.toString('base64')};
  if(common.programId!==MAGPI_IDL.address)return {...common,status:'opaque_external' as const,name:null,description:'External instruction: inspect with its program-specific decoder.',arguments:null};
  try{
   const decoded=decodeInstruction(ix.data);
   const definition=MAGPI_IDL.instructions.find(d=>d.name===decoded.name)!;
   if(ix.keys.length<definition.accounts.length)throw Error('Missing named accounts');
   return {...common,status:'decoded' as const,name:decoded.name,description:descriptions[decoded.name],arguments:toAgentJson(decoded.args),
    accounts:common.accounts.map((a,i)=>({...a,role:definition.accounts[i]?.name??'remaining_account'}))};
  }catch{
   return {...common,status:'invalid_or_unknown' as const,name:null,description:'Cannot decode this instruction with the current SDK; stop and inspect the wire and SDK version.',arguments:null};
  }
 });
}
