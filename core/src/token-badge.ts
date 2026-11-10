// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Token badges: the assigned operator's permissioned approval for restricted
 * Token-2022 mints. A badge admits a mint at market creation; it never makes a
 * blocked token transferable.
 */
import { PublicKey, type AccountMeta } from '@solana/web3.js';
import './market.js';
import { PROGRAM_ID } from './index.js';
export function tokenBadgeAddress(mint:PublicKey){return PublicKey.findProgramAddressSync([Buffer.from('token-badge'),mint.toBuffer()],PROGRAM_ID)[0];}
/** Append required badges in base/quote order, after any anchor witnesses. */
export function tokenBadgeMetas(mints:PublicKey[]):AccountMeta[]{return mints.map(mint=>({pubkey:tokenBadgeAddress(mint),isSigner:false,isWritable:false}));}
