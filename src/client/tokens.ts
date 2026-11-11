/**
 * The few token-program instructions a Magpi transaction needs around it:
 * the owner's token accounts and wrapped SOL. Built here directly so the SDK
 * carries no token-library dependency. All of them go in the same transaction
 * as the Magpi instruction they serve.
 */
import {PublicKey, SystemProgram, TransactionInstruction} from '@solana/web3.js';
import {TOKEN_PROGRAM} from '../../core/src/index.js';
import {TOKEN_2022_PROGRAM} from '../../core/src/state.js';
import type {ChainAccount} from './accounts.js';

export const ASSOCIATED_TOKEN_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
/** Wrapped SOL: the mint that stands for native SOL inside token programs. */
export const WRAPPED_SOL_MINT = new PublicKey('So11111111111111111111111111111111111111112');
/** Size of a classic token account. Token-2022 accounts can be larger: see `walletAccountBytes`. */
export const TOKEN_ACCOUNT_BYTES = 165;

export {TOKEN_PROGRAM, TOKEN_2022_PROGRAM};

/** The owner's associated token account for `mint` under `tokenProgram`. */
export function associatedTokenAddress(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey = TOKEN_PROGRAM): PublicKey {
  return PublicKey.findProgramAddressSync([owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM)[0];
}

/** Creates the associated token account if it does not exist; succeeds when it does. */
export function createAssociatedTokenAccountIdempotent(p: {payer: PublicKey; owner: PublicKey; mint: PublicKey; tokenProgram?: PublicKey}): TransactionInstruction {
  const tokenProgram = p.tokenProgram ?? TOKEN_PROGRAM;
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM,
    keys: [
      {pubkey: p.payer, isSigner: true, isWritable: true},
      {pubkey: associatedTokenAddress(p.owner, p.mint, tokenProgram), isSigner: false, isWritable: true},
      {pubkey: p.owner, isSigner: false, isWritable: false},
      {pubkey: p.mint, isSigner: false, isWritable: false},
      {pubkey: SystemProgram.programId, isSigner: false, isWritable: false},
      {pubkey: tokenProgram, isSigner: false, isWritable: false},
    ],
    data: Buffer.from([1]),
  });
}

/** Moves `lamports` of native SOL into the owner's wrapped-SOL account and updates its token balance. */
export function wrapSol(p: {owner: PublicKey; lamports: bigint}): TransactionInstruction[] {
  if (p.lamports <= 0n) return [];
  const account = associatedTokenAddress(p.owner, WRAPPED_SOL_MINT);
  return [
    SystemProgram.transfer({fromPubkey: p.owner, toPubkey: account, lamports: p.lamports}),
    new TransactionInstruction({programId: TOKEN_PROGRAM, keys: [{pubkey: account, isSigner: false, isWritable: true}], data: Buffer.from([17])}),
  ];
}

/** Closes the owner's wrapped-SOL account: its whole balance and rent return to the owner as native SOL. */
export function unwrapSol(p: {owner: PublicKey}): TransactionInstruction {
  const account = associatedTokenAddress(p.owner, WRAPPED_SOL_MINT);
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      {pubkey: account, isSigner: false, isWritable: true},
      {pubkey: p.owner, isSigner: false, isWritable: true},
      {pubkey: p.owner, isSigner: true, isWritable: false},
    ],
    data: Buffer.from([9]),
  });
}

/** Extension types a Token-2022 mint carries (empty for a classic mint or one without extensions). */
function mintExtensions(mint: ChainAccount): number[] {
  const types: number[] = [], data = mint.data;
  if (!mint.owner.equals(TOKEN_2022_PROGRAM) || data.length <= 166) return types;
  for (let at = 166; at + 4 <= data.length;) {
    const type = data.readUInt16LE(at), length = data.readUInt16LE(at + 2);
    if (type === 0) break;
    types.push(type);
    at += 4 + length;
  }
  return types;
}

// Bytes each mint extension adds to a token account of that mint: transfer fee (1),
// non-transferable (9), transfer hook (14), pausable (26). Each is a 4-byte header plus its data.
const ACCOUNT_EXTENSION_BYTES: Record<number, number> = {1: 12, 9: 4, 14: 5, 26: 4};

/**
 * Size of an associated token account of `mint`: 165 bytes for a classic mint.
 * Under Token-2022 the account also records that its owner is fixed, plus
 * whatever the mint's extensions require of its accounts.
 */
export function walletAccountBytes(mint: ChainAccount): number {
  if (!mint.owner.equals(TOKEN_2022_PROGRAM)) return TOKEN_ACCOUNT_BYTES;
  return 170 + mintExtensions(mint).reduce((sum, type) => sum + (ACCOUNT_EXTENSION_BYTES[type] ?? 0), 0);
}

/** Size of the pool vault the program creates for `mint` (the program's own sizing rule). */
export function vaultAccountBytes(mint: ChainAccount): number {
  const extra = mintExtensions(mint).reduce((sum, type) => sum + (type === 9 ? 8 : ACCOUNT_EXTENSION_BYTES[type] ?? 0), 0);
  return extra === 0 ? TOKEN_ACCOUNT_BYTES : TOKEN_ACCOUNT_BYTES + extra + 1;
}

/** Decimals of a mint account (classic or Token-2022). */
export function mintDecimals(mint: ChainAccount): number {
  if (mint.data.length < 82 || !(mint.owner.equals(TOKEN_PROGRAM) || mint.owner.equals(TOKEN_2022_PROGRAM))) throw new Error(`Not a token mint: ${mint.key.toBase58()}`);
  return mint.data[44];
}

/** Token balance (atoms) of a token account, or 0 when it does not exist. */
export function tokenBalance(account: ChainAccount | null): bigint {
  if (!account) return 0n;
  if (account.data.length < TOKEN_ACCOUNT_BYTES) throw new Error(`Not a token account: ${account.key.toBase58()}`);
  return account.data.readBigUInt64LE(64);
}
