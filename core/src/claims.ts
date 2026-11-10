// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Claims earned whole fees under current token transfer rules. */
import {PublicKey, type AccountMeta} from '@solana/web3.js';
import {ALL,buildMagpiInstruction,pageAddress} from './market.js';

type ClaimAccounts = {owner:PublicKey;pool:PublicKey;position:PublicKey;base_vault:PublicKey;quote_vault:PublicKey;user_base_token_account:PublicKey;user_quote_token_account:PublicKey;base_token_program:PublicKey;quote_token_program:PublicKey};
/** Both assets, or one. The native instruction takes per-asset maxima; a side
 * maps to `[ALL, 0]`-style maxima. An asset with maximum zero is
 * neither paid nor validated, so its wallet, vault, mint or hook state cannot
 * block the other asset, and its token slots may be read-only. */
export type ClaimSide = 'both'|'base'|'quote';
export function claimMaxima(side:ClaimSide):{maximumBase:bigint;maximumQuote:bigint}{
 if(side==='both')return {maximumBase:ALL,maximumQuote:ALL};
 if(side==='base')return {maximumBase:ALL,maximumQuote:0n};
 if(side==='quote')return {maximumBase:0n,maximumQuote:ALL};
 throw Error('Select the fee asset explicitly');
}
function rejectLegacyMinima(p:object){
 if(['minimumNetBase','minimumNetQuote','minimumNet','min_base_amount','min_quote_amount'].some(k=>k in p))throw Error('Claim receipt minima are no longer supported');
}
const u64=(n:unknown):n is bigint=>typeof n==='bigint'&&n>=0n&&n<(1n<<64n);
function bounds(p:{maximumBase?:bigint;maximumQuote?:bigint;side?:ClaimSide}){
 rejectLegacyMinima(p);
 const explicit=p.maximumBase!==undefined||p.maximumQuote!==undefined;
 if(explicit&&p.side!==undefined)throw Error('Provide claim maxima or a side, not both');
 const maxima=explicit?{maximumBase:p.maximumBase??0n,maximumQuote:p.maximumQuote??0n}:claimMaxima(p.side??'both');
 if(!u64(maxima.maximumBase)||!u64(maxima.maximumQuote))throw Error('Invalid u64 claim maxima');
 return {max_base_amount:maxima.maximumBase,max_quote_amount:maxima.maximumQuote};
}
/** The bin pages a claim over `ids` settles, as writable account metas in
 * ascending page order. Native `claim_swap_fee` checkpoints each selected bin
 * through its page, read from the remaining accounts after any token-transfer
 * context; a non-empty selection without them is rejected (`Invalid`). */
export function claimPages(pool:PublicKey,ids:readonly number[]):AccountMeta[]{
 return [...new Set(ids.map(id=>Math.floor(id/256)))].sort((a,b)=>a-b).map(page=>({pubkey:pageAddress(pool,page),isSigner:false,isWritable:true}));
}
/** `maximumBase`/`maximumQuote` cap the payout per asset (the lesser of fee
 * credit and the maximum is paid; ALL claims everything). Without
 * maxima, `side` (default both) selects the assets to claim in full.
 * Pages: a claim that selects bins needs their pages after the token context.
 * When `remainingAccounts` carries none of them they are appended (`claimPages`);
 * when it carries all of them it is used as given; a partial set is refused,
 * because the page list must be complete and ordered. An empty selection claims
 * retained credit only and takes no page. */
export function claimInstruction(p:{accounts:ClaimAccounts;ids:number[];maximumBase?:bigint;maximumQuote?:bigint;side?:ClaimSide;remainingAccounts?:AccountMeta[]}){
 const limits=bounds(p);
 if(p.ids.length>2048||p.ids.some((id,i)=>!Number.isInteger(id)||id< -524287||id>524287||(i>0&&id<=p.ids[i-1])))throw Error('Claim IDs must be sorted, unique absolute bins');
 const supplied=p.remainingAccounts??[],pages=claimPages(p.accounts.pool,p.ids);
 const present=pages.filter(page=>supplied.some(a=>a.pubkey.equals(page.pubkey))).length;
 if(present!==0&&present!==pages.length)throw Error('Claim page accounts are incomplete: supply every page of the selected bins, or none to have them derived');
 return buildMagpiInstruction('claim_swap_fee',p.accounts,{ids:p.ids,...limits},present?supplied:[...supplied,...pages]);
}

/** Claim one asset's fees without withdrawing shares; the other asset's fees
 * stay in the position. Use it when only one asset is wanted, or while the
 * other asset cannot transfer (frozen, paused, deficit or failing hook).
 */
export function claimSwapFeeSide(p:{accounts:ClaimAccounts;ids:number[];base:boolean;remainingAccounts?:AccountMeta[]}){
 rejectLegacyMinima(p);
 if(typeof p.base!=='boolean')throw Error('Select the fee asset explicitly');
 return claimInstruction({accounts:p.accounts,ids:p.ids,side:p.base?'base':'quote',remainingAccounts:p.remainingAccounts});
}
