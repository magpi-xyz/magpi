// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Default Magpi transport: mainnet-active v1. Instruction builders remain transport-independent. */
import type {TransactionInstruction} from '@solana/web3.js';
import {
  AccountRole, address, blockhash, createTransactionMessage,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageConfig, appendTransactionMessageInstructions,
  signTransactionMessageWithSigners, compileTransaction, getTransactionEncoder, getSignatureFromTransaction,
  type TransactionSigner, type V1TransactionConfig,
} from '@solana/kit';

export type V1Budget = Required<Pick<V1TransactionConfig,'computeUnitLimit'|'loadedAccountsDataSizeLimit'>> & Pick<V1TransactionConfig,'priorityFeeLamports'|'heapSize'>;
export const V1_FEATURE = 'txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL';

/** Pure construction/signing; never fetches accounts or sends a transaction. */
function prepareV1Transaction(args: {
  payer: TransactionSigner;
  signers?: TransactionSigner[];
  instructions: TransactionInstruction[];
  lifetime: {blockhash:string;lastValidBlockHeight:bigint};
  budget: V1Budget;
}) {
  const {budget}=args;
  if(!Number.isSafeInteger(budget.computeUnitLimit)||budget.computeUnitLimit<1||budget.computeUnitLimit>1_400_000
    ||!Number.isSafeInteger(budget.loadedAccountsDataSizeLimit)||budget.loadedAccountsDataSizeLimit<1||budget.loadedAccountsDataSizeLimit>64*1024*1024
    ||(budget.priorityFeeLamports!==undefined&&(budget.priorityFeeLamports<0n||budget.priorityFeeLamports>(1n<<64n)-1n))
    ||(budget.heapSize!==undefined&&(!Number.isSafeInteger(budget.heapSize)||budget.heapSize<32768||budget.heapSize>262144||budget.heapSize%1024!==0)))throw new Error('Invalid v1 resource budget');
  if(args.instructions.length===0||args.instructions.length>64)throw new Error('V1 requires 1-64 instructions');
  const accounts=new Set([String(args.payer.address)]),requiredSigners=new Set([String(args.payer.address)]);
  for(const ix of args.instructions){accounts.add(ix.programId.toBase58());for(const k of ix.keys){accounts.add(k.pubkey.toBase58());if(k.isSigner)requiredSigners.add(k.pubkey.toBase58());}}
  if(accounts.size>64)throw new Error('V1 transaction exceeds 64 accounts');
  if(requiredSigners.size>12)throw new Error('V1 transaction exceeds 12 signatures');
  const signers=new Map([args.payer,...(args.signers??[])].map(s=>[String(s.address),s]));
  const instructions=args.instructions.map(ix=>{
    if(ix.programId.toBase58()==='ComputeBudget111111111111111111111111111111')throw new Error('Set v1 budget in message config');
    return {programAddress:address(ix.programId.toBase58()),data:ix.data,accounts:ix.keys.map(k=>{
      const a=address(k.pubkey.toBase58()),signer=signers.get(a);
      if(k.isSigner&&!signer)throw new Error('Missing transaction signer');
      if(k.isSigner)return {address:a,role:k.isWritable?AccountRole.WRITABLE_SIGNER:AccountRole.READONLY_SIGNER,signer:signer!} as const;
      return {address:a,role:k.isWritable?AccountRole.WRITABLE:AccountRole.READONLY} as const;
    })};
  });
  const message=appendTransactionMessageInstructions(instructions,setTransactionMessageConfig(budget,setTransactionMessageLifetimeUsingBlockhash({blockhash:blockhash(args.lifetime.blockhash),lastValidBlockHeight:args.lifetime.lastValidBlockHeight},setTransactionMessageFeePayerSigner(args.payer,createTransactionMessage({version:1})))));
  // Reject transport errors before invoking wallet/hardware signers. Empty
  // signature slots have exactly the same wire length as final signatures.
  const planned=compileTransaction(message);
  const plannedWire=getTransactionEncoder().encode(planned);
  if(plannedWire.length>4096)throw new Error('V1 transaction exceeds 4096 bytes');
  return {message,planned,plannedWire,accounts,requiredSigners};
}
export type V1TransactionArgs=Parameters<typeof prepareV1Transaction>[0];
/** Build the complete zero-signature envelope for simulation before key access. */
export function planV1Transaction(args:V1TransactionArgs){
 const p=prepareV1Transaction(args);return {transaction:p.planned,wire:Buffer.from(p.plannedWire),messageBytes:Buffer.from(p.planned.messageBytes),accounts:p.accounts.size,signatures:p.requiredSigners.size};
}
export async function buildV1Transaction(args:V1TransactionArgs){
  const {message,planned,plannedWire,accounts,requiredSigners}=prepareV1Transaction(args);
  const transaction=await signTransactionMessageWithSigners(message);
  if(!Buffer.from(transaction.messageBytes).equals(Buffer.from(planned.messageBytes)))throw new Error('V1 message changed during signing; rebuild and revalidate');
  const wire=Buffer.from(getTransactionEncoder().encode(transaction));
  if(wire.length!==plannedWire.length)throw new Error('V1 transaction envelope changed during signing');
  return {transaction,wire,wireBytes:wire.length,headroomBytes:4096-wire.length,accounts:accounts.size,signatures:requiredSigners.size,base64:wire.toString('base64'),signature:getSignatureFromTransaction(transaction)};
}

/** Feature-account bytes plus a coherent current slot; absence/future activation rejects. */
export function v1FeatureActive(account:{key:string;owner:string;data:Buffer}|null,slot:bigint):boolean {
  return account!==null&&account.key===V1_FEATURE&&account.owner==='Feature111111111111111111111111111111111111'
    &&account.data.length===9&&account.data[0]===1&&account.data.readBigUInt64LE(1)<=slot;
}
