// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Resolve callbacks for exact gross transfer amounts. Quotes cannot predict whether
 * an arbitrary issuer hook will accept; simulate the final transaction before signing. */
import {Connection, PublicKey, SystemProgram, type AccountMeta} from '@solana/web3.js';
import {assertHookExtraCount,swapFromSnapshot,quoteTransport,type QuoteRequest,inspectMintAdmission,inspectHookMetadata,resolveHookMeta,type MarketAccount} from './market.js';
import {TOKEN_PROGRAM} from './index.js';

export type HookTransfer={mint:PublicKey;source:PublicKey;destination:PublicKey;authority:PublicKey;grossAmount:bigint;epoch:bigint};
const readonly=(pubkey:PublicKey):AccountMeta=>({pubkey,isSigner:false,isWritable:false});
export const hookMetadataAddress=(mint:PublicKey,hook:PublicKey)=>PublicKey.findProgramAddressSync([Buffer.from('extra-account-metas'),mint.toBuffer()],hook)[0];
/** Section consumed by selected-side recovery, or after the ordinary two-mint
 * token prefix in base/quote order. Metadata and mint must remain read-only.
 * Uses the same SPL account resolver compiled into the native program, via WASM. */
export async function resolveTransferHookAccounts(connection:Connection,t:HookTransfer):Promise<AccountMeta[]> {
 t={...t};
 const account=await connection.getAccountInfo(t.mint,'confirmed');
 if(!account||account.executable)throw Error('Missing mint');
 const inspection=inspectMintAdmission({key:t.mint,owner:account.owner,data:account.data},t.epoch,t.grossAmount);
 const hook=inspection.hookProgram;
 if(!hook)return [];
 const metadata=hookMetadataAddress(t.mint,hook);
 const [program,validation]=await connection.getMultipleAccountsInfo([hook,metadata],'confirmed');
 if(!program?.executable)throw Error('Transfer hook program is not executable');
 if(validation?.executable)throw Error('Executable hook metadata');
 if(!validation||validation.data.length===0){
  if(validation&&!validation.owner.equals(SystemProgram.programId))throw Error('Invalid empty hook metadata owner');
  return [readonly(hook),readonly(metadata)];
 }
 if(!validation.owner.equals(hook))throw Error('Invalid hook metadata owner');
 const count=inspectHookMetadata(validation.data);
 assertHookExtraCount(count);
 const previous=[t.source,t.mint,t.destination,t.authority,metadata].map(readonly);
 const initial=await connection.getMultipleAccountsInfo(previous.map(m=>m.pubkey),'confirmed');
 if(initial.length!==previous.length)throw Error('Incomplete hook seed account response');
 const accounts:MarketAccount[]=previous.map((m,i)=>({key:m.pubkey,owner:initial[i]?.owner??SystemProgram.programId,data:initial[i]?.data??Buffer.alloc(0)}));
 // Bind mint and metadata seed data to the exact observations authenticated above.
 accounts[1]={key:t.mint,owner:account.owner,data:account.data};
 accounts[4]={key:metadata,owner:validation.owner,data:validation.data};
 const extras:AccountMeta[]=[];
 for(let index=0;index<count;index++){
  const meta=resolveHookMeta({metadata:validation.data,index,program:hook,amount:t.grossAmount,previous:accounts});
  const duplicates=previous.filter(a=>a.pubkey.equals(meta.pubkey));
  if(duplicates.length){meta.isSigner&&=duplicates.some(a=>a.isSigner);meta.isWritable&&=duplicates.some(a=>a.isWritable);}
  if(meta.isSigner)throw Error('Hook requires an unrelated signer');
  if(meta.isWritable&&(meta.pubkey.equals(t.mint)||meta.pubkey.equals(metadata)))throw Error('Hook requires mutable mint or metadata');
  extras.push(meta);previous.push(meta);
  if(index+1<count){const next=await connection.getAccountInfo(meta.pubkey,'confirmed');accounts.push({key:meta.pubkey,owner:next?.owner??SystemProgram.programId,data:next?.data??Buffer.alloc(0)});}
 }
 return [readonly(hook),readonly(metadata),...extras];
}
/** Both sides are explicit because dynamic PDA seeds may depend on direction,
 * source/destination, account data and the exact gross transfer amount. */
/** An asset that moves nothing (zero gross amount) gets no hook section and its
 * mint is never read on chain, so its issuer state cannot block the other asset.
 * Only Token-2022 mints can be closed: a missing non-moving mint keeps the prefix. */
export async function resolveTokenContext(connection:Connection,base:HookTransfer,quote:HookTransfer):Promise<AccountMeta[]> {
 base={...base};quote={...quote};
 const section=(t:HookTransfer)=>t.grossAmount===0n?Promise.resolve([]):resolveTransferHookAccounts(connection,t);
 const [baseHook,quoteHook]=await Promise.all([section(base),section(quote)]);
 // Each present section starts with its hook program and validation PDA.
 assertHookExtraCount(Math.max(0, baseHook.length - 2) + Math.max(0, quoteHook.length - 2));
 const mints=await connection.getMultipleAccountsInfo([base.mint,quote.mint],'confirmed');
 if(mints.some((a,i)=>!a&&[base,quote][i].grossAmount!==0n))throw Error('Missing mint');
 if(mints.every(a=>a?.owner.equals(TOKEN_PROGRAM)))return [];
 return [readonly(base.mint),readonly(quote.mint),...baseHook,...quoteHook];
}

/** Construct a swap with exact amount-dependent hook sections. Refresh and
 * simulate after resolution: a hook's state can change between RPC and execution. */
export async function swapWithHooks(connection:Connection,r:QuoteRequest,user:PublicKey,userBase:PublicKey,userQuote:PublicKey){
 if(arguments.length>5)throw Error('Swap expiry argument was removed');
 const clone=(a:MarketAccount)=>({...a,data:Buffer.from(a.data)});
 r={...r,market:clone(r.market),baseVault:clone(r.baseVault),quoteVault:clone(r.quoteVault),
  pages:r.pages.map(clone),anchor:r.anchor.map(clone),tokenMints:r.tokenMints?.map(clone),clock:r.clock?clone(r.clock):undefined};
 const amounts=quoteTransport(r);
 if(!r.tokenMints?.length)return swapFromSnapshot(r,user,userBase,userQuote);
 if(r.tokenMints.length!==2||!r.clock)throw Error('Two mint accounts and Clock are required');
 const epoch=r.clock.data.readBigUInt64LE(16);
 const [base,quote]=r.tokenMints;
 const baseInput=!r.buyBase;
 const [baseHooks,quoteHooks]=await Promise.all([
  resolveTransferHookAccounts(connection,{mint:base.key,source:baseInput?userBase:r.baseVault.key,destination:baseInput?r.baseVault.key:userBase,authority:baseInput?user:r.market.key,grossAmount:baseInput?amounts.grossInput:amounts.grossOutput,epoch}),
  resolveTransferHookAccounts(connection,{mint:quote.key,source:baseInput?r.quoteVault.key:userQuote,destination:baseInput?userQuote:r.quoteVault.key,authority:baseInput?r.market.key:user,grossAmount:baseInput?amounts.grossOutput:amounts.grossInput,epoch})]);
 assertHookExtraCount(Math.max(0, baseHooks.length - 2) + Math.max(0, quoteHooks.length - 2));
 return {...swapFromSnapshot(r,user,userBase,userQuote,[...baseHooks,...quoteHooks]),transport:amounts};
}
