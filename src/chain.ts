// Reading a chain through public endpoints that need no key and allow web pages. It only ever asks
// questions (eth_call, eth_getStorageAt, eth_getCode, …): nothing here can send a transaction.

export interface Chain {
  id: number;
  /** Every answer is about this block. */
  block: number;
  /** When it was made, in seconds. */
  time: number;
  /** What a view function answers, as hexadecimal; undefined when it reverts or the address has no code. */
  call(to: string, data: string): Promise<string | undefined>;
  /** A storage slot, now or at an earlier block. */
  slot(of: string, slot: bigint, block?: number): Promise<bigint>;
  /** The first bytes of the code at an address: enough to tell a wallet ("0x") from a contract. */
  code(of: string): Promise<string>;
  /** Every contract that has a part in answering a call, as the chain ran it. Undefined when the endpoint cannot say. */
  touched(to: string, data: string): Promise<string[] | undefined>;
  /** Everything that was asked and answered so far; can be given back to `connect`. */
  memory: Record<string, string | null>;
}

/**
 * Tenderly and dRPC also keep old state, which the backtest needs. All of these answer pages on other
 * origins (checked 2026-12-28).
 */
const ENDPOINTS: Record<number, string[]> = {
  1: ['https://gateway.tenderly.co/public/mainnet', 'https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'],
  10: ['https://optimism-rpc.publicnode.com', 'https://mainnet.optimism.io', 'https://optimism.drpc.org'],
  56: ['https://bsc-rpc.publicnode.com', 'https://bsc-mainnet.public.blastapi.io', 'https://bsc-dataseed.bnbchain.org'],
  100: ['https://gateway.tenderly.co/public/gnosis', 'https://gnosis-rpc.publicnode.com', 'https://rpc.gnosischain.com'],
  130: ['https://gateway.tenderly.co/public/unichain', 'https://unichain-rpc.publicnode.com', 'https://mainnet.unichain.org'],
  137: ['https://gateway.tenderly.co/public/polygon', 'https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org'],
  146: ['https://sonic-rpc.publicnode.com', 'https://rpc.soniclabs.com', 'https://gateway.tenderly.co/public/sonic'],
  8453: ['https://gateway.tenderly.co/public/base', 'https://base-rpc.publicnode.com', 'https://mainnet.base.org'],
  42161: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum.drpc.org'],
  43114: ['https://api.avax.network/ext/bc/C/rpc', 'https://gateway.tenderly.co/public/avalanche', 'https://avalanche-c-chain-rpc.publicnode.com'],
  59144: ['https://linea-rpc.publicnode.com', 'https://rpc.linea.build', 'https://gateway.tenderly.co/public/linea'],
  534352: ['https://scroll-rpc.publicnode.com', 'https://rpc.scroll.io', 'https://scroll.drpc.org'],
  11155111: ['https://gateway.tenderly.co/public/sepolia', 'https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'],
};

export interface ConnectOptions {
  /** Read at this block instead of the latest one. */
  block?: number;
  /** Your own endpoints, tried in order. */
  urls?: string[];
  get?: typeof fetch;
  memory?: Record<string, string | null>;
}

interface Asked {
  method: string;
  params: unknown[];
  done: (answer: string | null) => void;
  fail: (e: Error) => void;
}
interface Reply {
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string };
}

const hex = (n: number | bigint) => `0x${n.toString(16)}`;
const NOBODY = '0x0000000000000000000000000000000000000000';
/** The call itself failed, which is an answer. Everything else that goes wrong is the endpoint's trouble. */
const REVERTED = /revert|invalid opcode|out of gas|stack (under|over)flow|invalid jump|gas uint64 overflow|undefined instruction|contract call/i;
const BATCH = 20;

export async function connect(id: number, { block, urls = ENDPOINTS[id], get = fetch, memory = {} }: ConnectOptions = {}): Promise<Chain> {
  if (!urls?.length) throw new Error(`No public endpoint is known for chain ${id}. Give one with --rpc.`);
  const waiting: Asked[] = [];
  let running = false;
  // An endpoint that cannot answer something (old state, a busy hour) is moved to the back.
  const order = [...urls];

  /** One request at a time, with everything that is waiting in it. These services are free and shared. */
  const flush = async () => {
    running = true;
    await new Promise((next) => setTimeout(next, 0));
    while (waiting.length) {
      const batch = waiting.splice(0, BATCH);
      try {
        const answers = await send(batch);
        batch.forEach((q, i) => {
          q.done(answers[i]);
        });
      } catch (e) {
        for (const q of batch) q.fail(e as Error);
      }
    }
    running = false;
  };

  const send = async (batch: Asked[]): Promise<Array<string | null>> => {
    const answers: Array<string | null | undefined> = batch.map(() => undefined);
    let trouble = '';
    for (let attempt = 0; attempt < order.length * 3; attempt++) {
      const open = batch.map((_, i) => i).filter((i) => answers[i] === undefined);
      if (!open.length) break;
      const url = order[0];
      try {
        const r = await get(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(open.map((i) => ({ jsonrpc: '2.0', id: i, method: batch[i].method, params: batch[i].params }))),
        });
        const said = (await r.json()) as Reply | Reply[];
        if (!Array.isArray(said)) throw new Error(said.error?.message ?? `it answered ${r.status}`);
        for (const reply of said) {
          if (typeof reply.id !== 'number' || !open.includes(reply.id)) continue;
          if (reply.error) {
            if (reply.error.code === 3 || REVERTED.test(reply.error.message ?? '')) answers[reply.id] = null;
            else trouble = reply.error.message ?? '';
          } else if (reply.result !== undefined) answers[reply.id] = typeof reply.result === 'string' ? reply.result : JSON.stringify(reply.result);
        }
      } catch (e) {
        trouble = e instanceof Error ? e.message : String(e);
      }
      if (answers.some((a) => a === undefined)) {
        order.push(order.shift()!);
        // Every endpoint has had its turn: give them a moment.
        if ((attempt + 1) % order.length === 0) await new Promise((next) => setTimeout(next, 500 * (attempt + 1)));
      }
    }
    if (answers.some((a) => a === undefined)) throw new Error(`Could not read chain ${id}: ${trouble || 'no endpoint answered'}.`);
    return answers as Array<string | null>;
  };

  const pending = new Map<string, Promise<string | null>>();
  const ask = (method: string, params: unknown[], at?: string): Promise<string | null> => {
    const all = at ? [...params, at] : params;
    const key = `${method} ${JSON.stringify(all)}`;
    if (key in memory) return Promise.resolve(memory[key]);
    let p = pending.get(key);
    if (!p) {
      p = new Promise<string | null>((done, fail) => waiting.push({ method, params: all, done, fail })).then((answer) => {
        memory[key] = answer;
        return answer;
      });
      pending.set(key, p);
      if (!running) void flush();
    }
    return p;
  };

  // A little behind the head, so that every endpoint has the block already.
  const number = block ?? Number((await ask('eth_blockNumber', [])) ?? 0) - 2;
  const tag = hex(number);
  const head = JSON.parse((await ask('eth_getBlockByNumber', [tag, false])) ?? 'null') as { timestamp: string } | null;
  if (!head) throw new Error(`Chain ${id} has no block ${number}.`);
  // Only the time is needed; the rest of the header would fill the memory.
  memory[`eth_getBlockByNumber ${JSON.stringify([tag, false])}`] = JSON.stringify({ timestamp: head.timestamp });
  return {
    id,
    block: number,
    time: Number(head.timestamp),
    call: async (to, data) => {
      const answer = await ask('eth_call', [{ to, data }], tag);
      return answer && answer !== '0x' ? answer : undefined;
    },
    slot: async (of, slot, then) => BigInt((await ask('eth_getStorageAt', [of, hex(slot)], then === undefined ? tag : hex(then))) || '0x0'),
    code: async (of) => {
      const start = ((await ask('eth_getCode', [of], tag)) ?? '0x').slice(0, 122);
      memory[`eth_getCode ${JSON.stringify([of, tag])}`] = start;
      return start;
    },
    touched: async (to, data) => {
      try {
        const answer = await ask('eth_createAccessList', [{ from: NOBODY, to, data }], tag);
        const list = JSON.parse(answer ?? 'null') as { accessList?: Array<{ address: string }>; error?: string } | null;
        if (!list?.accessList || list.error) return undefined;
        const found = list.accessList.map((a) => a.address.toLowerCase());
        // The slots are not used, and there can be hundreds.
        memory[`eth_createAccessList ${JSON.stringify([{ from: NOBODY, to, data }, tag])}`] = JSON.stringify({
          accessList: found.map((address) => ({ address })),
        });
        return found;
      } catch {
        return undefined; // Not every endpoint offers this. It is a help, not a need.
      }
    },
    memory,
  };
}

/** The n-th 32-byte word of an answer. */
export const word = (answer: string | undefined, n = 0): bigint | undefined => {
  const at = 2 + n * 64;
  return answer && answer.length >= at + 64 ? BigInt(`0x${answer.slice(at, at + 64)}`) : undefined;
};
/** A word as an address; undefined for zero and for anything that is not one. */
export const asAddress = (w: bigint | undefined): string | undefined => (w && w >> 160n === 0n ? `0x${w.toString(16).padStart(40, '0')}` : undefined);
