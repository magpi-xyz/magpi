// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Synthetic, self-consistent Regime Adaptive market snapshot for storage planning
 * tests that must not depend on generated native artifacts. Pages and positions are
 * built with the SDK's own layout constructors; vaults are classic SPL accounts. */
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {PROGRAM_ID,TOKEN_PROGRAM} from '../../src/index.js';
import {identityPreimage,marketAccountSize,marketAddress,vaultAddress,encodePolicy,positionAddress,type Policy,type MarketAccount} from '../../src/market.js';
export const POLICY:Policy={kind:'regimeAdaptive',maxFeeRatePpb:100000000,filterSeconds:1,decaySeconds:2,reductionBps:0,control:0,maximumAccumulator:1,directionSameBps:10000};
export const BASE=new PublicKey(Buffer.alloc(32,1)),QUOTE=new PublicKey(Buffer.alloc(32,2));
/** Rent::default minimum balance: (128 + bytes) * 3480 * 2 lamports. */
export const rentForBytes=(bytes:number)=>BigInt(128+bytes)*6960n;
export function syntheticMarket(p:{step:number;active:number;principalBase?:bigint;principalQuote?:bigint}):MarketAccount{
 const identity=createHash('sha256').update(identityPreimage(BASE,QUOTE,p.step,0,POLICY)).digest();
 const key=marketAddress(BASE,QUOTE,p.step,0,POLICY),data=Buffer.alloc(marketAccountSize(POLICY,0));
 data.set([207,39,184,167,121,63,220,220]);let o=8;
 for(const k of [BASE,QUOTE,vaultAddress(key,BASE),vaultAddress(key,QUOTE)]){k.toBuffer().copy(data,o);o+=32;}
 identity.copy(data,o);o+=32;data.writeUInt16LE(p.step,o);o+=2;data.writeUInt32LE(0,o);o+=4;
 const policy=encodePolicy(POLICY,0);data.writeUInt32LE(policy.length,o);o+=4;policy.copy(data,o);o+=policy.length;
 data.writeInt32LE(p.active,o);data.writeInt32LE(p.active,o+11);
 data[o+8]=data[o+9]=1;data[o+10]=PublicKey.findProgramAddressSync([Buffer.from('magpi-market-v1'),identity],PROGRAM_ID)[1];
 data.writeBigUInt64LE(p.principalBase??0n,o+32);data.writeBigUInt64LE(p.principalQuote??0n,o+40);
 o+=32+48;TOKEN_PROGRAM.toBuffer().copy(data,o);TOKEN_PROGRAM.toBuffer().copy(data,o+32);
 return {key,owner:PROGRAM_ID,data};
}
export function vault(market:PublicKey,mint:PublicKey,amount:bigint):MarketAccount{
 const data=Buffer.alloc(165);mint.toBuffer().copy(data,0);market.toBuffer().copy(data,32);data.writeBigUInt64LE(amount,64);data[108]=1;
 return {key:vaultAddress(market,mint),owner:TOKEN_PROGRAM,data};
}
/** Empty position (no rows) holding principal credit, at an explicit capacity. */
export function creditPosition(p:{market:PublicKey;owner:PublicKey;positionId:bigint;capacity:number;creditBase?:bigint;creditQuote?:bigint}){
 const data=Buffer.alloc(216+92*p.capacity),id=Buffer.alloc(8);id.writeBigUInt64LE(p.positionId);
 data.write('MGPIPS01');p.owner.toBuffer().copy(data,8);p.market.toBuffer().copy(data,40);data.writeBigUInt64LE(p.positionId,72);data.writeUInt16LE(p.capacity,82);
 data[132]=PublicKey.findProgramAddressSync([Buffer.from('magpi-position-v1'),p.market.toBuffer(),p.owner.toBuffer(),id],PROGRAM_ID)[1];
 data.writeBigUInt64LE(p.creditBase??0n,136);data.writeBigUInt64LE(p.creditQuote??0n,144);
 return {key:positionAddress(p.market,p.owner,p.positionId),owner:PROGRAM_ID,data,lamports:rentForBytes(data.length),executable:false};
}
/** Market bytes after liquidity lands on `pages`: funded-bin count and both
 * directory bitmaps (word bit plus summary bit), as native maintains them. */
export function withFundedPages(market:MarketAccount,fundedBins:number,pages:number[]):MarketAccount{
 const data=Buffer.from(market.data),policyEnd=8+32*5+2+4+4+encodePolicy(POLICY,0).length,root=data.length-1040;
 data.writeUInt32LE(fundedBins,policyEnd+4);
 for(const page of pages){const index=page+2048,word=Math.floor(index/64);
  for(const half of [0,520]){const at=root+half+word*8;data.writeBigUInt64LE(data.readBigUInt64LE(at)|(1n<<BigInt(index%64)),at);const sum=root+half+512;data.writeBigUInt64LE(data.readBigUInt64LE(sum)|(1n<<BigInt(word)),sum);}}
 return {...market,data};
}
