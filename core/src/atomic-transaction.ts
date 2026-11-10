// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Explicit legacy/v0 compatibility transport. Magpi defaults to v1 below. */
import {
  AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, TransactionInstruction,
  TransactionMessage, VersionedTransaction, type VersionedMessage,
} from '@solana/web3.js';

export const LEGACY_V0_PACKET_BYTES = 1232;
export class AtomicTransactionError extends Error {
  constructor(public readonly reason: 'size'|'accounts'|'lookup'|'budget'|'instructions', message: string) { super(message); this.name='AtomicTransactionError'; }
}
const short = (n:number) => n<128?1:n<16384?2:3;
/** Includes every required 64-byte signature, even before a wallet signs. */
export function transactionEnvelope(message:VersionedMessage) {
  const keys=message.staticAccountKeys.length, signatures=message.header.numRequiredSignatures;
  let bytes=3+short(keys)+32*keys+32+short(message.compiledInstructions.length);
  for(const ix of message.compiledInstructions) bytes+=1+short(ix.accountKeyIndexes.length)+ix.accountKeyIndexes.length+short(ix.data.length)+ix.data.length;
  let accounts=keys;
  if(message.version!== 'legacy') {
    bytes+=1+short(message.addressTableLookups.length);
    for(const table of message.addressTableLookups) {
      bytes+=32+short(table.writableIndexes.length)+table.writableIndexes.length+short(table.readonlyIndexes.length)+table.readonlyIndexes.length;
      accounts+=table.writableIndexes.length+table.readonlyIndexes.length;
    }
  }
  return {wireBytes:short(signatures)+64*signatures+bytes,accounts,signatures};
}
export type AtomicTransactionOptions={
  payer:PublicKey; recentBlockhash:string; instructions:TransactionInstruction[];
  computeUnitLimit:number; microLamports:bigint;
  lookupTables?:AddressLookupTableAccount[];
  /** Slot from the same confirmed bank used to fetch lookup tables. New tables
   * must be confirmed and extended before this slot; never create one in this transaction. */
  lookupContextSlot?:number;
  /** Supported cluster account-lock limit; conservative default 64. */
  accountLimit?:number;
  /** Omit setComputeUnitPrice when microLamports is 0 (saves its bytes). Off by
   * default: existing workflow fixtures pin the two-instruction budget prefix. */
  omitZeroComputeUnitPrice?:boolean;
};
/** Builds ONE unsigned transaction. Never splits, sends, weakens guards, or creates
 * LUTs. Include all setup, wrappers, tips and external routes in instructions first.
 * Fit is a transport guarantee, not a simulation or economic-success guarantee. */
export function buildLegacyAtomicTransaction(o:AtomicTransactionOptions) {
  if(!Number.isInteger(o.computeUnitLimit)||o.computeUnitLimit<1||o.computeUnitLimit>1_400_000||o.microLamports<0n||o.microLamports>(1n<<64n)-1n)
    throw new AtomicTransactionError('budget','Invalid compute budget');
  if(!o.instructions.length||o.instructions.some(i=>i.programId.equals(ComputeBudgetProgram.programId)))
    throw new AtomicTransactionError('instructions','Supply operation instructions without compute-budget instructions; the builder adds both budget instructions');
  const accountLimit=o.accountLimit??64;
  if(!Number.isInteger(accountLimit)||accountLimit<1||accountLimit>256)throw new AtomicTransactionError('accounts','Invalid account limit');
  const tables=o.lookupTables??[];
  if(tables.length){
    if(o.lookupContextSlot===undefined||!Number.isSafeInteger(o.lookupContextSlot)||o.lookupContextSlot<0)throw new AtomicTransactionError('lookup','Confirmed lookup context slot is required');
    if(new Set(tables.map(t=>t.key.toBase58())).size!==tables.length)throw new AtomicTransactionError('lookup','Duplicate lookup tables');
    for(const t of tables)if(t.state.deactivationSlot!==(1n<<64n)-1n||t.state.lastExtendedSlot>=o.lookupContextSlot!)
      throw new AtomicTransactionError('lookup','Lookup table is deactivated or has not passed its extension slot');
  }
  const price=o.omitZeroComputeUnitPrice&&o.microLamports===0n?[]:[ComputeBudgetProgram.setComputeUnitPrice({microLamports:o.microLamports})];
  const instructions=[ComputeBudgetProgram.setComputeUnitLimit({units:o.computeUnitLimit}),...price,...o.instructions];
  const tm=new TransactionMessage({payerKey:o.payer,recentBlockhash:o.recentBlockhash,instructions});
  const candidates:VersionedMessage[]=[tm.compileToLegacyMessage()];
  if(tables.length)candidates.push(tm.compileToV0Message(tables));
  const measured=candidates.map(message=>({message,...transactionEnvelope(message)})).sort((a,b)=>a.wireBytes-b.wireBytes);
  const fit=measured.find(m=>m.wireBytes<=LEGACY_V0_PACKET_BYTES&&m.accounts<=accountLimit);
  if(!fit){const best=measured[0];if(best.accounts>accountLimit)throw new AtomicTransactionError('accounts',`Atomic operation needs ${best.accounts} accounts; configured limit is ${accountLimit}`);
    throw new AtomicTransactionError('size',`Atomic operation needs ${best.wireBytes} bytes; packet limit is ${LEGACY_V0_PACKET_BYTES}. Use a compact template/range, an existing confirmed lookup table, or explicitly select a smaller segment. No transactions were split.`);}
  const transaction=new VersionedTransaction(fit.message);
  if(transaction.serialize().length!==fit.wireBytes)throw new Error('Transaction envelope mismatch');
  return {transaction,wireBytes:fit.wireBytes,headroomBytes:LEGACY_V0_PACKET_BYTES-fit.wireBytes,accounts:fit.accounts,signatures:fit.signatures};
}

/** Fit as many instructions as possible into one transaction and
 * start another only when the 1232-byte packet or the account limit forces it.
 * Each group is a run of instructions that must land together (for example one
 * rent-minimal composite); groups are packed whole and in order, never split or
 * reordered. Greedy next-fit is optimal for an order-preserving partition
 * because adding instructions never shrinks a transaction. A group that does
 * not fit on its own is refused. A zero priority price omits setComputeUnitPrice
 * unless `omitZeroComputeUnitPrice: false`. Compute limit per transaction is the sum of
 * `computeUnitsPerGroup` for its groups when given (groups whose sum would pass
 * 1.4M go to separate transactions; a single group above 1.4M is refused), else
 * `computeUnitLimit`. Each transaction is built with buildLegacyAtomicTransaction;
 * transactions after the first commit independently: re-read state between them. */
export function packInstructionGroups(o:Omit<AtomicTransactionOptions,'instructions'>&{groups:TransactionInstruction[][];computeUnitsPerGroup?:number[]}){
  if(!o.groups.length||o.groups.some(g=>!g.length))throw new AtomicTransactionError('instructions','Every instruction group needs at least one instruction');
  if(o.computeUnitsPerGroup&&(o.computeUnitsPerGroup.length!==o.groups.length||o.computeUnitsPerGroup.some(n=>!Number.isInteger(n)||n<1)))throw new AtomicTransactionError('budget','Provide one positive compute estimate per group');
  const MAX_COMPUTE_UNITS=1_400_000;
  if(o.computeUnitsPerGroup?.some(n=>n>MAX_COMPUTE_UNITS))throw new AtomicTransactionError('budget','An instruction group needs more than 1,400,000 compute units; a group is never split');
  const limit=(groups:number[])=>o.computeUnitsPerGroup?groups.reduce((n,i)=>n+o.computeUnitsPerGroup![i],0):o.computeUnitLimit;
  const build=(groups:number[])=>{
    const instructions=groups.flatMap(i=>o.groups[i]),computeUnitLimit=limit(groups);
    // The compute budget is a packing limit like the packet and the account list.
    if(o.computeUnitsPerGroup&&computeUnitLimit>MAX_COMPUTE_UNITS)throw new AtomicTransactionError('size','Combined compute estimates exceed 1,400,000 units');
    return {groups,instructions,computeUnitLimit,...buildLegacyAtomicTransaction({...o,omitZeroComputeUnitPrice:o.omitZeroComputeUnitPrice??true,instructions,computeUnitLimit})};
  };
  const fits=(e:unknown)=>e instanceof AtomicTransactionError&&(e.reason==='size'||e.reason==='accounts');
  const alone=(i:number)=>{try{return build([i]);}catch(e){if(fits(e))throw new AtomicTransactionError((e as AtomicTransactionError).reason,`Instruction group ${i} does not fit one transaction on its own (${(e as Error).message}); a group is never split`);throw e;}};
  const transactions:ReturnType<typeof build>[]=[];let current:ReturnType<typeof build>|null=null;
  for(let i=0;i<o.groups.length;i++){
    if(!current){current=alone(i);continue;}
    try{current=build([...current.groups,i]);}catch(e){if(!fits(e))throw e;transactions.push(current);current=alone(i);}
  }
  transactions.push(current!);
  return {transactions,transactionCount:transactions.length,atomicAcrossTransactions:transactions.length===1};
}

/** Default Magpi atomic workflow: v1, inline accounts, no lookup tables. Explicit
 * CU and loaded-data budgets are required; priority fees are total lamports. */
export {buildV1Transaction as buildAtomicTransaction} from './v1.js';
