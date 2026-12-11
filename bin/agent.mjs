import {PublicKey, VersionedMessage} from '@solana/web3.js';
import {describePosition, fromAtoms, toAtoms} from '@magpi/sdk';

export const planners = ['createPool', 'openPosition', 'deposit', 'withdraw', 'recentre', 'settleFees', 'exit', 'swap', 'syncActiveBin'];
const aliases = new Map(Object.entries({rebalance: 'recentre', reshape: 'recentre', claim: 'settleFees', compound: 'settleFees', close: 'exit'}));
export const actions = [...planners, ...aliases.keys(), 'findPools', 'findPositions', 'pool', 'position', 'quote'];
const addresses = new Set(['pool', 'owner', 'user', 'payer', 'creator', 'mintA', 'mintB', 'mint', 'pubkey', 'of']);
const flags = new Set(['wrapSol','unwrapSol','inverse','allowEmptyPages','keepRange','syncPoolPrice','compoundFees','principalCredit','compound','isSigner','isWritable']);

function decode(key, value) {
  if (['__proto__','constructor','prototype'].includes(key)) throw new Error('Invalid field');
  if (addresses.has(key) || (key === 'sell' && !['base','quote'].includes(value))) {
    if (typeof value !== 'string') throw new Error(key + ' requires a base58 address');
    return new PublicKey(value);
  }
  if (key === 'accounts' || key === 'admissionProof') return value.map(address => decode('pubkey', address));
  if (/Atoms$|Lamports$/.test(key) || ['positionId','revision','numerator','denominator'].includes(key)) {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error(key + ' requires an unsigned integer string');
    return BigInt(value);
  }
  if (flags.has(key) && typeof value !== 'boolean') throw new Error(key + ' requires a boolean');
  if (key === 'claim' && typeof value !== 'boolean' && !['base','quote'].includes(value)) throw new Error('Invalid claim');
  if (value === null) throw new Error(key + ' cannot be null');
  if (Array.isArray(value)) return value.map(item => decode('', item));
  if (typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,decode(k,v)]));
  return value;
}

export async function runAction(client, action, request) {
  if (!actions.includes(action)) throw new Error('Unknown action ' + action);
  if (!request || Array.isArray(request) || typeof request !== 'object') throw new Error('Expected a JSON object');
  const input = decode('', request);
  const method = aliases.get(action) ?? action;
  if (action === 'findPools') return (await client.findPools(input.mintA,input.mintB)).map(({address,state}) => ({address, mode: state.policy.kind, binStepBps: state.step}));
  if (action === 'findPositions') return (await client.findPositions(input)).map(({address,pool,positionId}) => ({address,pool,positionId}));
  if (action === 'position') {
    const {pool,position} = await client.position(input);
    return position ? describePosition(pool,position) : {position:null,slot:pool.slot};
  }
  if (action === 'pool') {
    const p = await client.pool(input.pool,{pages:'none'});
    return {pool:p.address,slot:p.slot,mode:p.state.policy.kind,activeBin:p.state.active,baseMint:p.base.mint,quoteMint:p.quote.mint,baseDecimals:p.base.decimals,quoteDecimals:p.quote.decimals};
  }
  if (action === 'reshape') {
    if (!input.shape || input.keepRange === false) throw new Error('reshape requires a shape and keeps the held bins');
    input.keepRange = true;
  }
  if (action === 'claim' || action === 'compound') {
    if ('claim' in input || 'compound' in input) throw new Error('Use settleFees to combine settlement options');
    input.claim = action === 'claim';
    input.compound = action === 'compound';
  }
  if (action === 'openPosition' && input.range === undefined) input.range = {fundedBins:'default'};
  if (action === 'quote' || action === 'swap') {
    if (input.slippageBps === undefined && input.minAmountOutAtoms === undefined) input.slippageBps = 300;
    if (action === 'quote') return client.quote(input);
  }
  let tokens, feeMode;
  if ('funding' in input) {
    if (!['openPosition','deposit'].includes(action) || 'maxBaseAtoms' in input || 'maxQuoteAtoms' in input) throw new Error('Use funding alone on openPosition or deposit');
    if (!Array.isArray(input.funding) || !input.funding.length || input.funding.length > 2) throw new Error('Supply one or both pool mints');
    const pool = await client.pool(input.pool,{pages:'none'});
    feeMode = pool.state.policy.kind;
    tokens = Object.fromEntries(['base','quote'].map(s => [s,{mint:pool[s].mint.toBase58(),decimals:pool[s].decimals}]));
    const seen = new Set();
    input.maxBaseAtoms = input.maxQuoteAtoms = 0n;
    for (const entry of input.funding) {
      if (!entry || typeof entry !== 'object' || Object.keys(entry).some(k => !['mint','amount'].includes(k))) throw new Error('Each funding entry requires mint and amount');
      const side = ['base','quote'].find(s => pool[s].mint.equals(entry.mint));
      if (!side || seen.has(side) || typeof entry.amount !== 'string') throw new Error('Funding requires distinct pool mints and decimal amount strings');
      seen.add(side);
      input[side === 'base' ? 'maxBaseAtoms' : 'maxQuoteAtoms'] = toAtoms(entry.amount,pool[side].decimals);
    }
    delete input.funding;
  }
  const plan = await client.plan[method](input);
  let networkFeeLamports = null;
  try {
    const {blockhash} = await client.connection.getLatestBlockhash('confirmed');
    let sum = 0n;
    for (const {transaction} of plan.transactions) {
      const message = VersionedMessage.deserialize(transaction.message.serialize());
      message.recentBlockhash = blockhash;
      const {value} = await client.connection.getFeeForMessage(message, 'confirmed');
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('Fee unavailable');
      sum += BigInt(value);
    }
    networkFeeLamports = sum.toString();
  } catch {
    // A fee lookup is optional. Never present an unavailable estimate as zero.
  }
  return {status:'PREVIEW / UNSIGNED', ...plan.describe(), requestedAction:action, pool:input.pool?.toBase58() ?? plan.preview.pool?.toBase58(), tokens, feeMode, shape: ['openPosition','deposit','recentre'].includes(method) ? (typeof input.shape === 'string' ? input.shape : input.shape ? 'custom' : 'spot') : undefined, networkFeeLamports};
}

export const json = value => JSON.stringify(value, (_,v) => typeof v === 'bigint' ? v.toString() : v, 2);
export function display(result) {
  if (!result?.preview) return json(result);
  const {allocation,...preview} = result.preview;
  const lines = [result.status + '    ' + result.requestedAction + '    slot ' + result.slot];
  if (result.pool) lines.push('Pool  ' + result.pool);
  lines.push(result.atomic ? 'Atomic plan' : 'Staged plan: transactions execute separately');
  if (result.feeMode) lines.push('Fee mode  ' + result.feeMode);
  if (result.shape) lines.push('Shape  ' + result.shape);
  if (allocation) {
    const units = (side,amount) => result.tokens ? fromAtoms(BigInt(amount),result.tokens[side].decimals) : amount;
    for (const side of ['base','quote']) {
      lines.push('Deposit  ' + units(side,preview.deposit[side+'Atoms']) + ' ' + (result.tokens?.[side].mint ?? side + ' atoms'));
    }
    lines.push('Position  ' + preview.position + '  (id ' + preview.positionId + ')');
    if (preview.range) lines.push('Funded bins  ' + allocation.length + '  |  range ' + preview.range.lowerBin + ' to ' + preview.range.upperBin + '  |  active ' + preview.range.activeBin);
    lines.push(result.tokens ? 'Bin | base added | quote added' : 'Bin | base atoms added | quote atoms added');
    const sides = ['base','quote'];
    const peaks = sides.map(side => allocation.reduce((max,row) => {
      const amount = BigInt(row[side + 'Atoms']);
      return amount > max ? amount : max;
    },0n));
    for (const row of allocation) {
      const columns = sides.map((side,index) => {
        const amount = BigInt(row[side + 'Atoms']);
        const width = amount ? Number((amount * 10n + peaks[index] - 1n) / peaks[index]) : 0;
        return (units(side,amount) + ' ' + '#'.repeat(width)).trim();
      });
      lines.push([row.bin,...columns].join('  |  '));
    }
    if (preview.unplacedBins.length) lines.push('Unfunded requested bins  ' + preview.unplacedBins.join(', '));
  } else {
    lines.push(json(preview));
  }
  lines.push('Rent paid  ' + result.rent.paidLamports + ' lamports (includes ' + result.rent.pageLamports + ' non-refundable page rent)',
    'Rent returned  ' + result.rent.refundedLamports + ' lamports',
    result.networkFeeLamports === null ? 'Network fee estimate unavailable' : 'Estimated network fee  ' + result.networkFeeLamports + ' lamports');
  for (const warning of result.warnings) lines.push('Warning  ' + warning.code + '  ' + warning.message);
  return lines.join('\n');
}
