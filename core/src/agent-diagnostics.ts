// GENERATED from the upstream Magpi SDK; verified by tools/check-core.mjs. Do not edit here.
/** Advisory diagnostics. Never sends, retries, changes limits or authorizes execution. */
import {MAGPI_IDL} from './idl.js';

export type AgentNextAction = 'use_another_token_account'|'adjust_amount'|'inspect_request'|'refresh_and_replan'|'wait_for_enablement'|'inspect_token'|'inspect_authority'|'inspect_source'|'stop_and_investigate'|'grow_position'|'grow_page'|'raise_amount'|'refresh_position'|'withdraw_whole_row'|'withdraw_and_claim_then_close';
const advice: Record<number, [string, AgentNextAction, string]> = {
  6000:['Invalid','inspect_request','Malformed arguments or wrong account relationship: a request defect, not market state. Rebuild the instruction from the IDL.'],
  6001:['Math','stop_and_investigate','Checked arithmetic, decode or domain failure. Not a market condition; preserve the request and report it.'],
  6002:['Paused','wait_for_enablement','Inspect market status; do not retry a new exposure until deposits or swaps are enabled.'],
  6003:['TokenUnsupported','inspect_token','Inspect mint extensions and current transfer support; a badge does not guarantee transport.'],
  6004:['Ownership','inspect_authority','Check signer and ownership constraints. Administration uses the live program upgrade authority.'],
  6005:['Slippage','refresh_and_replan','A caller minimum or maximum was not met (swap output, redeployed, compounded or receipt minima). Refresh the preview and resend; widen bounds only with authorization.'],
  6006:['QuoteExpired','refresh_and_replan','The active bin moved outside the signed window. Refresh state and the expected active bin, then replan.'],
  6007:['AnchorAccounts','inspect_source','Resolve and authenticate the complete anchor account context.'],
  6008:['AnchorRevision','refresh_and_replan','Refresh the admitted anchor revision and quote.'],
  6009:['AnchorHealth','inspect_source','Inspect source layout, configuration and custody; do not substitute another source.'],
  6010:['AnchorLiquidity','inspect_source','The source fails its admitted permanent-liquidity floor.'],
  6011:['AnchorDepth','refresh_and_replan','Source output rounds to zero; a different amount is a new plan requiring the same authorization limits.'],
  6012:['AnchorCapacity','refresh_and_replan','Complete-input source capacity is unavailable; propose a new bounded plan, never silently split.'],
  6013:['Inventory','refresh_and_replan','No funded bins remain in that direction (swap ran past the last funded bin, or a sync interval holds the asset a swap in that direction would fill). Reduce the amount or refresh eligible bins; never change direction silently.'],
  6014:['VaultLimit','stop_and_investigate','Settlement backing check failed. Preserve evidence and investigate.'],
  6015:['QuoteState','stop_and_investigate','Native quote state is invalid. Preserve evidence and investigate.'],
  6016:['PositionFull','grow_position','The position has no free row for a new bin: increase_position_capacity, or remove a row first.'],
  6017:['PageFull','grow_page','The bin page has no free slot for a new bin: grow_bin_page_capacity, or target bins on another page.'],
  6018:['BelowEntryFloor','raise_amount','A fresh row would hold fewer shares than the entry floor: raise the per-bin amount or use fewer bins. The funding preview shows the floor.'],
  6019:['NothingPlaced','refresh_and_replan','No target accepted any amount at the live active bin (sideless plan, or every row skipped). Replan the targets around the current active bin.'],
  6020:['Remainder','withdraw_whole_row','A partial burn would leave an uncovered remainder: burn the whole row, or keep at least the entry floor.'],
  6021:['NotHeld','refresh_position','The position holds no shares or credit for the selected source bins or credit draw. Refresh the position and replan.'],
  6022:['PositionNotEmpty','withdraw_and_claim_then_close','Close requires zero shares and zero credit: remove_liquidity (including principal credit) and claim_swap_fee first.'],
  6023:['Invariant','stop_and_investigate','An internal accounting invariant failed. Never retry; preserve the transaction and report it.'],
  6026:['TokenAccount','use_another_token_account','Use an initialized token account with the correct mint and owner, without required incoming memos for payouts or an enabled CPI guard for deposits.'],
  6027:['EdgeAboveSourceFee','inspect_source','Creation requires an edge strictly below the live source fee in both directions. Refresh the authenticated source and propose a valid edge; changing the edge creates a different market identity and requires caller approval.'],
  6024:['ZeroOutput','adjust_amount','Swap output or a final remainder rounds to zero: adjust the amount by one atom and requote; increasing alone is not guaranteed to help.'],
 6025:['PageGrowthLimit','refresh_and_replan','Page growth exceeds 74 slots per instruction or total capacity 256: refresh the page, split permitted growth stages, or replan; do not blindly retry.'],
};
export type MagpiFailureDiagnostic = {
  origin:'magpi'|'external'|'unknown'; programId:string|null; code:number|null;
  name:string; nextAction:AgentNextAction; explanation:string; automaticRetry:false;
};
/** Attribute only a balanced invocation trace with a program-generated failure.
 * Numeric Custom codes alone are not globally unique. Propagated CPI failures
 * retain their deepest failing program; missing/truncated traces stay unknown. */
export function diagnoseMagpiFailure(error:unknown, logs:readonly string[]|null|undefined):MagpiFailureDiagnostic {
  const unknown:MagpiFailureDiagnostic={origin:'unknown',programId:null,code:null,name:'UnattributedFailure',nextAction:'inspect_request',explanation:'Inspect the original error and complete simulation logs; no safe automatic retry is implied.',automaticRetry:false};
  if(!error || typeof error!=='object' || !('InstructionError' in error))return unknown;
  const failure=(error as {InstructionError:unknown}).InstructionError;
  if(!Array.isArray(failure)||failure.length!==2||!Number.isSafeInteger(failure[0])||failure[0]<0)return unknown;
  const detail=failure[1];
  if(!detail||typeof detail!=='object'||!('Custom' in detail)||!Number.isSafeInteger(detail.Custom)||detail.Custom<0||detail.Custom>0xffff_ffff)return unknown;
  const code=detail.Custom as number;
  if(!logs)return {...unknown,code};
  const stack:string[]=[];let cause:{programId:string;code:number}|null=null;let terminal=false;
  for(const line of logs){
    const invoke=/^Program ([1-9A-HJ-NP-Za-km-z]+) invoke \[(\d+)\]$/.exec(line);
    const success=/^Program ([1-9A-HJ-NP-Za-km-z]+) success$/.exec(line);
    const failed=/^Program ([1-9A-HJ-NP-Za-km-z]+) failed: custom program error: 0x([0-9a-f]+)$/i.exec(line);
    if(invoke){if(cause||terminal||Number(invoke[2])!==stack.length+1)return {...unknown,code};stack.push(invoke[1]);}
    else if(success){if(terminal||stack.pop()!==success[1])return {...unknown,code};cause=null;}
    else if(failed){
      if(terminal||stack.pop()!==failed[1])return {...unknown,code};
      const n=Number.parseInt(failed[2],16);
      if(!Number.isSafeInteger(n)||n>0xffff_ffff)return {...unknown,code};
      cause??={programId:failed[1],code:n};
      if(!stack.length)terminal=true;
    } else if(line.startsWith('Log truncated')||/^Program \S+ (invoke|success|failed:)/.test(line))return {...unknown,code};
  }
  if(!terminal||stack.length||!cause||cause.code!==code)return {...unknown,code};
  if(cause.programId!==MAGPI_IDL.address)return {...unknown,origin:'external',programId:cause.programId,code,name:'ExternalProgramFailure',explanation:'A downstream or external program failed; decode using that program’s interface.'};
  const entry=advice[code];
  if(!entry)return {...unknown,programId:cause.programId,code};
  return {origin:'magpi',programId:cause.programId,code,name:entry[0],nextAction:entry[1],explanation:entry[2],automaticRetry:false};
}
export class MagpiSimulationError extends Error {
  readonly diagnostic:MagpiFailureDiagnostic;
  readonly logs:readonly string[]|null;
  constructor(readonly simulationError:unknown, logs:readonly string[]|null|undefined) {
    const diagnostic=diagnoseMagpiFailure(simulationError,logs);
    super(`Magpi workflow simulation failed: ${diagnostic.name}: ${diagnostic.explanation}`);
    this.name='MagpiSimulationError';this.logs=logs?[...logs]:null;this.diagnostic=diagnostic;
  }
}

/** Supply observations for the ORIGINAL signature and blockhash lifetime from
 * the same cluster. Absence, expiry and timeouts never prove non-execution. */
export function assessMagpiSubmission(p:{status:{confirmationStatus:'processed'|'confirmed'|'finalized'|null;err:unknown}|null;currentBlockHeight:bigint;lastValidBlockHeight:bigint}) {
  if(typeof p.currentBlockHeight!=='bigint'||typeof p.lastValidBlockHeight!=='bigint'||p.currentBlockHeight<0n||p.lastValidBlockHeight<0n)throw Error('Nonnegative bigint block heights required');
  const common={automaticRetry:false as const};
  if(p.status){
    if(!['processed','confirmed','finalized',null].includes(p.status.confirmationStatus)||p.status.err===undefined)throw Error('Invalid signature status');
    if(p.status.confirmationStatus==='finalized')return p.status.err===null
      ?{...common,state:'succeeded' as const,nextAction:'do_not_resubmit' as const}
      :{...common,state:'failed' as const,nextAction:'diagnose_then_replan' as const};
    return {...common,state:'pending' as const,nextAction:'wait_for_finality' as const};
  }
  return p.currentBlockHeight>p.lastValidBlockHeight
    ?{...common,state:'unknown_expired' as const,nextAction:'reconcile_signature_history_and_effects' as const}
    :{...common,state:'unknown' as const,nextAction:'check_original_signature' as const};
}
