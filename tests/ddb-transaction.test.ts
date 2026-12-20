/**
 * DB-01 transactions (NEC-77): the transaction id and member hashes, byte for byte as the node computes
 * them, plus the ddb_submitSignedTransaction envelope and the retry loop.
 *
 * The vector constants are the node's, copied verbatim from ncogearthchain gossip/ddb/txn_vectors_test.go
 * (TestTransactionVectors; fixture vectorOpV2, network 0x9af). None is recomputed from src/ddb.ts. If one of
 * these fails, this SDK signs a transaction the chain refuses with "caller signature verification failed".
 */
import {
  Ddb,
  DdbCanonicalOpV2,
  buildDdbTransaction,
  canonicalDdbOperationHashV2,
  canonicalDdbTxnId,
  canonicalDdbTxnMemberHash,
  isRetryableDdbTxnSkip,
} from '../src/ddb';

const hex = (b: Uint8Array) => '0x' + Buffer.from(b).toString('hex');
const utf8 = (s: string) => new TextEncoder().encode(s);

const VECTOR_TXN_ID = '0x2d60f920ef99eb573789abcbed3b96674d200687f1aefde585940218d54287d2';
const VECTOR_MEMBER_HASHES = [
  '0x14d98987eb55726f24967b7cfb481c123c80daa4d82d956d5724f273210bdcf6',
  '0xd275a3170d14e08b39538d79b2b5e8488d1c0f1e8f6e3cb3a94e47e1c9a27f58',
];

// vectorOpV2 (the v2 preimage fixture) for InsertData (4) and UpdateData (5).
const fixOp = (type: number): DdbCanonicalOpV2 => ({
  type,
  chainId: 0x9af,
  schemaName: 'nec_vector_contract',
  data: utf8('{"contract_address":"0x00000000000000000000000000000000000000C0","k":"v"}'),
  from: '0x00000000000000000000000000000000000000a1',
  timestamp: 1700000000,
  gasLimit: 250000,
  nonce: 7,
  expiry: 1700000600,
  keyVersion: 3,
});
const VECTOR_READS = [{ table: 'accounts', pk: ['alice', null] }, {}];

async function deterministicKey() {
  // @ts-ignore - bundled JS without types
  const noblePQ: any = await import('../src/noble-post-quantum.js');
  const mldsa = (noblePQ.default || noblePQ).ml_dsa87;
  const seed = new Uint8Array(32);
  for (let i = 0; i < 32; i++) seed[i] = (i * 7 + 3) & 0xff;
  const kp = mldsa.keygen(seed);
  return { skHex: Buffer.from(kp.secretKey).toString('hex'), pub: kp.publicKey as Uint8Array, mldsa };
}

describe('DB-01 transaction vectors (Go == SDK)', () => {
  it('reproduces the node transaction id and each member signed hash', () => {
    const ops = [fixOp(4), fixOp(5)];
    const id = canonicalDdbTxnId(ops, 41, VECTOR_READS);
    expect(hex(id)).toBe(VECTOR_TXN_ID);
    ops.forEach((op, i) => expect(hex(canonicalDdbTxnMemberHash(op, id, i, ops.length))).toBe(VECTOR_MEMBER_HASHES[i]));
  });

  it('binds every member, the read version and the read set into the id', () => {
    const base = hex(canonicalDdbTxnId([fixOp(4), fixOp(5)], 41, VECTOR_READS));
    expect(hex(canonicalDdbTxnId([fixOp(5), fixOp(4)], 41, VECTOR_READS))).not.toBe(base); // reordered
    expect(hex(canonicalDdbTxnId([fixOp(4)], 41, VECTOR_READS))).not.toBe(base); // trimmed
    expect(hex(canonicalDdbTxnId([fixOp(4), fixOp(5)], 42, VECTOR_READS))).not.toBe(base); // read version
    expect(hex(canonicalDdbTxnId([fixOp(4), fixOp(5)], 41, [{ table: 'accounts', pk: ['alice', ''] }, {}]))).not.toBe(base); // NULL vs ''
    // A member hash is never the plain operation hash: the header is inside the signed preimage.
    const id = canonicalDdbTxnId([fixOp(4), fixOp(5)], 41, VECTOR_READS);
    expect(hex(canonicalDdbTxnMemberHash(fixOp(4), id, 0, 2))).not.toBe(hex(canonicalDdbOperationHashV2(fixOp(4))));
  });

  it('refuses the shapes the node refuses', () => {
    expect(() => canonicalDdbTxnId([], 0, [])).toThrow(/1\.\.4 operations/);
    expect(() => canonicalDdbTxnId([1, 2, 3, 4, 5].map(() => fixOp(4)), 0, [])).toThrow(/1\.\.4 operations/);
    expect(() => canonicalDdbTxnId([fixOp(4)], 0, Array.from({ length: 17 }, () => ({})))).toThrow(/at most 16/);
    expect(() => canonicalDdbTxnId([fixOp(4)], 0, [{ pk: ['x'] }])).toThrow(/no table/);
    expect(() => canonicalDdbTxnId([fixOp(4)], 0, [{ table: 't' }])).toThrow(/no key values/);
  });
});

describe('buildDdbTransaction / ddb_submitSignedTransaction', () => {
  const schema = 'c_0000000000000000000000000000000000abcdef';
  const transfer = [
    { typeName: 'callprocedure' as const, schemaName: schema, data: { procedure: 'debit', args: ['alice', '10'] } },
    { typeName: 'callprocedure' as const, schemaName: schema, data: { procedure: 'credit', args: ['bob', '10'] } },
  ];

  it('stamps every member, carries the read set on member 0 only, and signs what the node verifies', async () => {
    const { skHex, pub, mldsa } = await deterministicKey();
    const sent: any[] = [];
    const provider: any = {
      send: (method: string, params: any[]) => {
        sent.push({ method, params });
        return Promise.resolve(method === 'eth_chainId' ? '0x9af' : '0xcommit');
      },
    };
    const ddb = new Ddb(provider, { opPreimageVersion: 2 });
    const r = await ddb.submitTransactionSigned(skHex, transfer, {
      timestamp: 1700000000, readVersion: '0x29', reads: [{ table: 'accounts', pk: ['alice'] }, { table: 'accounts', pk: ['bob'] }],
    });
    expect(r.commitTxHash).toBe('0xcommit');
    const submit = sent.find((s) => s.method === 'ddb_submitSignedTransaction');
    expect(submit).toBeDefined();
    const envs = submit.params[0];
    expect(envs).toHaveLength(2);
    expect(envs[0].txn).toEqual({
      id: r.id, index: 0, count: 2, read_version: 41,
      reads: [{ table: 'accounts', pk: [{ String: 'alice', Valid: true }] }, { table: 'accounts', pk: [{ String: 'bob', Valid: true }] }],
    });
    expect(envs[1].txn).toEqual({ id: r.id, index: 1, count: 2 });
    for (const e of envs) {
      expect(e.expiry).toBeDefined(); // v2 envelope
      expect(e.from).toBe(envs[0].from);
      expect(e.nonce).not.toBe(envs[1 - envs.indexOf(e)].nonce); // one fresh nonce per member
    }
    // Each signature verifies over the member hash recomputed from the envelope's own fields.
    const ops: DdbCanonicalOpV2[] = envs.map((e: any) => ({
      type: 7, chainId: 0x9af, schemaName: e.schemaName, data: Buffer.from(e.data.slice(2), 'hex'), from: e.from,
      timestamp: BigInt(e.timestamp), gasLimit: BigInt(e.gasLimit), nonce: BigInt(e.nonce),
      expiry: BigInt(e.expiry), keyVersion: BigInt(e.keyVersion),
    }));
    const id = canonicalDdbTxnId(ops, 41, [{ table: 'accounts', pk: ['alice'] }, { table: 'accounts', pk: ['bob'] }]);
    expect(hex(id)).toBe(r.id);
    envs.forEach((e: any, i: number) => {
      const h = canonicalDdbTxnMemberHash(ops[i], id, i, 2);
      expect(hex(h)).toBe(r.operationHashes[i]);
      expect(mldsa.verify(pub, h, Buffer.from(e.callerSig.slice(2), 'hex'))).toBe(true);
    });
  });

  it('refuses two databases before any round trip', async () => {
    const { pub } = await deterministicKey();
    expect(() => buildDdbTransaction(
      [transfer[0], { ...transfer[1], schemaName: 'c_00000000000000000000000000000000000000ff' }],
      '0x00000000000000000000000000000000000000a1', pub, { chainId: 0x9af },
    )).toThrow(/ONE database/);
  });

  // This assertion replaces one that required the opposite ("rejects /preimage v2/"). The refusal was
  // wrong: the node parameterizes txnCommitment, appendTxnMember and checkTxnShape by the preimage and
  // stamps with currentOpPreimage(), so a v1 network accepts a v1 transaction. Keeping the refusal tied
  // ddb-transactions to activating ddb-op-preimage-v2, which breaks installed wallet builds.
  it('signs under v1 on a v1 network instead of refusing it', async () => {
    const { skHex, pub, mldsa } = await deterministicKey();
    const sent: any[] = [];
    const provider: any = {
      send: (method: string, params: any[]) => {
        sent.push({ method, params });
        return Promise.resolve(method === 'eth_chainId' ? '0x9af' : '0xcommit');
      },
    };
    const r = await new Ddb(provider, { opPreimageVersion: 1 })
      .submitTransactionSigned(skHex, transfer, { timestamp: 1700000000 });

    const envs = sent.find((s) => s.method === 'ddb_submitSignedTransaction').params[0];
    expect(envs).toHaveLength(2);
    for (const e of envs) {
      expect(e.expiry).toBeUndefined();     // a v1 envelope carries neither field,
      expect(e.keyVersion).toBeUndefined(); // because neither is in the v1 preimage
    }

    // The decisive check: each signature verifies over the member hash recomputed under V1 -- and the
    // same operations under v2 give a different id, so this is really the v1 construction and not v2
    // with the fields omitted.
    const ops: DdbCanonicalOpV2[] = envs.map((e: any) => ({
      type: 7, chainId: 0x9af, schemaName: e.schemaName, data: Buffer.from(e.data.slice(2), 'hex'), from: e.from,
      timestamp: BigInt(e.timestamp), gasLimit: BigInt(e.gasLimit), nonce: BigInt(e.nonce),
      expiry: BigInt(0), keyVersion: BigInt(0),
    }));
    const id = canonicalDdbTxnId(ops, 0, [], 1);
    expect(hex(id)).toBe(r.id);
    expect(hex(canonicalDdbTxnId(ops, 0, [], 2))).not.toBe(r.id);
    envs.forEach((e: any, i: number) => {
      const h = canonicalDdbTxnMemberHash(ops[i], id, i, 2, 1);
      expect(hex(h)).toBe(r.operationHashes[i]);
      expect(mldsa.verify(pub, h, Buffer.from(e.callerSig.slice(2), 'hex'))).toBe(true);
    });
  });

  it('retries a retryable conflict with a fresh read, and stops on any other skip', async () => {
    const { skHex } = await deterministicKey();
    const verdicts = ['txn_read_conflict', 'applied'];
    const provider: any = {
      send: (method: string) => {
        if (method === 'eth_chainId') return Promise.resolve('0x9af');
        if (method === 'ddb_submitSignedTransaction') return Promise.resolve('0xcommit');
        if (method === 'ddb_getCommitStatus') {
          const v = verdicts[0];
          if (v === 'applied') return Promise.resolve({ txHash: '0xcommit', status: 'applied', blockNumber: '0x2c', durable: true, readToken: '0x2c' });
          return Promise.resolve({ txHash: '0xcommit', status: 'skipped', reason: v });
        }
        return Promise.resolve(null);
      },
    };
    const ddb = new Ddb(provider, { opPreimageVersion: 2 });
    const reads: number[] = [];
    const out = await ddb.runTransaction(skHex, async (n) => {
      reads.push(n);
      if (n === 2) verdicts.shift();
      return { members: transfer, readVersion: 40 + n, reads: [{ table: 'accounts', pk: ['alice'] }] };
    }, { intervalMs: 1, timeoutMs: 200 });
    expect(out.attempts).toBe(2);
    expect(out.readToken).toBe('0x2c');
    expect(reads).toEqual([1, 2]);

    verdicts.splice(0, verdicts.length, 'unpayable_gas');
    await expect(ddb.runTransaction(skHex, async () => ({ members: transfer }), { intervalMs: 1, timeoutMs: 200 }))
      .rejects.toThrow(/SKIPPED/);
  });

  it('classifies skip reasons as the node does (IsRetryableTxnSkip)', () => {
    for (const r of ['txn_read_conflict', 'txn_read_too_old', 'row_lock_lost', 'state_chain_break']) expect(isRetryableDdbTxnSkip(r)).toBe(true);
    for (const r of ['txn_read_ahead', 'unpayable_gas', 'replay', undefined]) expect(isRetryableDdbTxnSkip(r)).toBe(false);
  });
});

/**
 * A transaction under operation preimage v1.
 *
 * These constants are the NODE's, printed by ncogearthchain gossip/ddb/txn_sdk_vectors_test.go
 * (TestDdbTxnSdkVectors) and copied verbatim -- none is recomputed from src/ddb.ts.
 *
 * That emitter is trustworthy for a specific, checked reason: it prints the SAME fixture under v2 as
 * well, and its v2 output was compared against this SDK's own buildDdbTransaction before any of the v1
 * numbers below were written down. The v2 arm matched on the id and both member hashes, which is what
 * makes the v1 arm evidence rather than a second guess from the same source.
 *
 * Why v1 transactions exist at all: the node parameterizes txnCommitment, appendTxnMember and block
 * validity's checkTxnShape by the preimage and stamps with currentOpPreimage(), so a network verifying
 * v1 accepts a v1 transaction. Signing them is what lets ddb-transactions be activated WITHOUT
 * ddb-op-preimage-v2, which is client-breaking for already-installed wallet builds.
 */
describe('DB-01 transaction vectors under preimage v1 (Go == SDK)', () => {
  const V1_FROM = '0x07481186602e0d0fc52d75a12332d34d4cd4cefc';
  const V1_SCHEMA = 'c_0000000000000000000000004d408a368e41a463';
  // Go marshals a map, so its JSON keys come out sorted: args before procedure. Keep this order.
  const v1Data = (procedure: string) => ({ args: ['DEL', 'Delhi North', 'IN'], procedure });
  const v1Members = [
    { typeName: 'callprocedure' as const, schemaName: V1_SCHEMA, data: v1Data('addStation'), nonce: 7, gasLimit: 200000 },
    { typeName: 'callprocedure' as const, schemaName: V1_SCHEMA, data: v1Data('renameStation'), nonce: 8, gasLimit: 200000 },
  ];
  // No expiry and no keyVersion: they are not in the v1 preimage, and buildDdbOp REFUSES them under
  // v1 rather than dropping them silently (a caller who thinks it bound an expiry would otherwise be
  // unprotected and never told). The node's emitter set both and still produced these exact v1
  // vectors, which is the same fact from the other side: under v1 they contribute nothing.
  const v1Opts = { chainId: 2570, timestamp: 1766000000, readVersion: 0, reads: [], preimageVersion: 1 as const };
  const V1_ID = '0x58c286c9a4ff618b9129f52d378c3847889d95d7d32b0e36c83f5974d5dd77c4';
  const V1_MEMBER_HASHES = [
    '0x5242c3ae8ab0844a5e1f3b4c381ab7408d1118f7a99d412277531c70172f6c63',
    '0xd5fe98b438489944634750a2fb4ff96abfa93fe930d7c66c2dcfec27d7c84f33',
  ];

  it('reproduces the node transaction id and member hashes under v1', () => {
    const p = buildDdbTransaction(v1Members, V1_FROM, new Uint8Array(32), v1Opts);
    expect(p.id).toBe(V1_ID);
    expect(p.members.map((m) => hex(m.hash))).toEqual(V1_MEMBER_HASHES);
  });

  it('still defaults to v2, so no existing caller changes behaviour', () => {
    const base = { chainId: 2570, timestamp: 1766000000, expiry: 1766000600, keyVersion: 1, readVersion: 0, reads: [] };
    const dflt = buildDdbTransaction(v1Members, V1_FROM, new Uint8Array(32), base);
    const v2 = buildDdbTransaction(v1Members, V1_FROM, new Uint8Array(32), { ...base, preimageVersion: 2 });
    expect(dflt.id).toBe(v2.id);
    expect(dflt.id).not.toBe(V1_ID);
  });

  it('refuses expiry and keyVersion under v1 rather than signing without them', () => {
    for (const extra of [{ expiry: 1766000600 }, { keyVersion: 1 }]) {
      expect(() => buildDdbTransaction(v1Members, V1_FROM, new Uint8Array(32), { ...v1Opts, ...extra }))
        .toThrow(/signed only under operation preimage v2/);
    }
  });

  it('binds the member header under v1 too: index and count change the signed hash', () => {
    const p = buildDdbTransaction(v1Members, V1_FROM, new Uint8Array(32), v1Opts);
    expect(hex(p.members[0].hash)).not.toBe(hex(p.members[1].hash));
    const one = buildDdbTransaction([v1Members[0]], V1_FROM, new Uint8Array(32), v1Opts);
    expect(one.id).not.toBe(V1_ID); // a different member count is a different transaction
  });
});
