/**
 * Reading accounts as they stood at one moment.
 *
 * Magpi planners and quotes are exact only against a coherent snapshot: a pool
 * read at one slot and its pages read at another do not add up, and the preview
 * refuses them or, worse, prices them wrongly. Every loader in this SDK goes
 * through `readAccounts`, which returns one slot for the whole read.
 */
import type {AccountInfo, Commitment, Connection, PublicKey} from '@solana/web3.js';

/** An account as read from chain: address, owner, data and lamports. */
/** An account as read from the chain. */
export type ChainAccount = {key: PublicKey; owner: PublicKey; data: Buffer; lamports: bigint; executable: boolean};

/** The RPC surface the SDK reads through. A `Connection` satisfies it. */
export type Reader = Pick<Connection, 'getMultipleAccountsInfoAndContext'>;

/** The accounts kept changing between the calls of one read. Retrying is the answer. */
export class IncoherentReadError extends Error {
  constructor(message = 'The accounts changed while they were being read; retry') {
    super(message);
    this.name = 'IncoherentReadError';
  }
}

/** A required account does not exist. `what` says which one in plain words. */
export class AccountNotFoundError extends Error {
  /** Which account, in plain words (for example "Pool"). */
  readonly what: string;
  /** Its address, when known. */
  readonly address?: PublicKey;
  constructor(what: string, address?: PublicKey) {
    super(address ? `${what} not found: ${address.toBase58()}` : `${what} not found`);
    this.name = 'AccountNotFoundError';
    this.what = what;
    if (address) this.address = address;
  }
}

/** RPC nodes accept at most 100 keys per getMultipleAccounts call. */
export const MAX_KEYS_PER_CALL = 100;

export const toChainAccount = (key: PublicKey, info: AccountInfo<Buffer> | null): ChainAccount | null =>
  info ? {key, owner: info.owner, data: Buffer.from(info.data), lamports: BigInt(info.lamports), executable: info.executable} : null;

export type ReadResult = {
  /** The slot every returned account was read at. */
  slot: number;
  /** One entry per requested key, `null` where no account exists. */
  accounts: (ChainAccount | null)[];
};

/**
 * Read `keys` at one slot.
 *
 * Up to 100 keys fit one RPC call, which is coherent by construction. A larger
 * read is split into calls made together, and is accepted only when every call
 * answered from the same slot and saw the same `sentinel` bytes (the pool,
 * re-read in each call). Otherwise it retries, then throws
 * `IncoherentReadError`. Reads this large are rare: a pool with more than
 * about 85 funded pages.
 */
export async function readAccounts(
  reader: Reader,
  keys: readonly PublicKey[],
  options: {commitment?: Commitment; sentinel?: PublicKey; attempts?: number} = {},
): Promise<ReadResult> {
  const commitment = options.commitment ?? 'confirmed';
  if (keys.length === 0) throw new Error('readAccounts needs at least one key');
  if (keys.length <= MAX_KEYS_PER_CALL) {
    const response = await reader.getMultipleAccountsInfoAndContext([...keys], commitment);
    return {slot: response.context.slot, accounts: response.value.map((info, i) => toChainAccount(keys[i], info))};
  }
  const sentinel = options.sentinel;
  if (!sentinel) throw new Error(`Reading ${keys.length} accounts needs more than one call; pass a sentinel account to prove the calls agree`);
  const perCall = MAX_KEYS_PER_CALL - 1;
  const chunks: PublicKey[][] = [];
  for (let at = 0; at < keys.length; at += perCall) chunks.push([sentinel, ...keys.slice(at, at + perCall)]);
  const attempts = options.attempts ?? 5;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const responses = await Promise.all(chunks.map(chunk => reader.getMultipleAccountsInfoAndContext(chunk, commitment)));
    const first = responses[0].value[0];
    const agree = responses.every(r => {
      const seen = r.value[0];
      return (seen === null && first === null) || (seen !== null && first !== null && Buffer.from(seen.data).equals(Buffer.from(first.data)) && seen.lamports === first.lamports);
    });
    if (!agree || responses.some(r => r.context.slot !== responses[0].context.slot)) continue;
    const accounts: (ChainAccount | null)[] = [];
    responses.forEach((r, c) => r.value.slice(1).forEach((info, i) => accounts.push(toChainAccount(chunks[c][i + 1], info))));
    return {slot: responses[0].context.slot, accounts};
  }
  throw new IncoherentReadError();
}
