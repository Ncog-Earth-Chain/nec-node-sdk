/**
 * Byte fields through a REAL Provider over HTTP.
 *
 * Provider turned every hex field that was not 20 or 32 bytes long into decimal text, bytes included: a validator's
 * public key came back as '107608072610492555...'. The tests of the methods that read those fields stayed green
 * because their stand-in replaced Provider and so skipped the conversion. Here the only thing that is not real is
 * the node: a local HTTP server that answers in the node's own wire form (ethapi types; quantities as 0x-hex).
 *
 * Two halves. "bytes" is red on 3.3.0. "quantities" passes on 3.3.0 too: it pins the shapes that wallets and the
 * explorer already read, which this fix must not move.
 */
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import type { AddressInfo } from 'net';
import { Interface } from 'ethers';
import { keccak_256 } from '@noble/hashes/sha3';
import { Provider } from '../src/provider';
import { Contract } from '../src/contract';
import { Ddb, ddbByteaFromRow } from '../src/ddb';
import { decodeGroupDurableReceiptRlp, verifyGroupDurableReceipt } from '../src/ddb-group-durable';
import { normalizeHexField, normalizeResponse } from '../src/utils';

const vector = (name: string) => fs.readFileSync(path.join(__dirname, 'vectors', name), 'utf8');
const V = JSON.parse(vector('db08_receipt_vectors.json'));
const VALID = V.cases.find((c: any) => c.name.startsWith('valid: every member'));
const FORGED = V.cases.find((c: any) => c.name.startsWith('forged signature'));
const RECORD = '0x' + vector('eco06_host_group_record_v3.hex').trim();

const q = (v: unknown) => '0x' + BigInt(v as any).toString(16); // a hexutil quantity
const hash = (b: string) => '0x' + b.repeat(32);
const addr = (b: string) => '0x' + b.repeat(20);

let server: http.Server;
let url = '';
let answers: Record<string, unknown> = {};
let calls: { method: string; params: any[] }[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const one = (r: any) => {
        calls.push({ method: r.method, params: r.params });
        return r.method in answers
          ? { jsonrpc: '2.0', id: r.id, result: answers[r.method] }
          : { jsonrpc: '2.0', id: r.id, error: { code: -32601, message: `the method ${r.method} does not exist` } };
      };
      const msg = JSON.parse(body);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(Array.isArray(msg) ? msg.map(one) : one(msg)));
    });
  });
  server.on('upgrade', (_req, socket) => socket.destroy()); // HTTP only: contract.events falls back to polling
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => { server.close(() => r()); }));
beforeEach(() => { answers = {}; calls = []; });

/** ddb_getDdbValidators {committee: true} as the node writes it (ethapi committeeView). */
const servedCommittee = () => ({
  validators: V.committee.members.map((m: any) => m.address),
  count: V.committee.members.length,
  threshold: V.committee.threshold,
  epoch: q(V.committee.epoch), networkId: q(V.committee.networkId), minSigners: V.committee.minSigners,
  committee: V.committee.members.map((m: any) => ({ address: m.address, publicKey: m.publicKey, weight: q(m.weight) })),
});
/** ddb_submitSignedOp's result with the receipt (ethapi GroupDurableReceiptJSON). */
const servedReceipt = (c: any) => ({
  commitTxHash: hash('cc'), operationHash: c.receipt.operationHash,
  groupDurableReceipt: { ...c.receipt, ackTimeSec: q(c.receipt.ackTimeSec), epoch: q(c.receipt.epoch) },
  groupDurableReceiptRlp: c.receiptRlp,
});

describe.each([[false], [true]])('bytes through a real Provider (exactNumbers: %s)', (exactNumbers) => {
  const provider = () => new Provider(url, { exactNumbers });
  const ddb = () => new Ddb(provider());

  test('a group-durability receipt verifies against a committee, both read through the Provider', async () => {
    answers = { ddb_getDdbValidators: servedCommittee(), ddb_submitSignedOp: servedReceipt(VALID) };
    const committee = await ddb().getDdbCommittee();
    expect(committee.members.map((m) => m.publicKey)).toEqual(V.committee.members.map((m: any) => m.publicKey));

    const prepared: any = { requestId: hash('01'), hash: new Uint8Array(32), envelope: {} };
    const got = await ddb().submitSignedOpDetailed(prepared, '0x01', { groupDurableReceipt: true });
    const opts = { operationHash: VALID.receipt.operationHash };
    const verdict = await verifyGroupDurableReceipt(got.groupDurableReceipt!, committee, opts);
    expect(verdict).toMatchObject({ valid: true, signers: VALID.receipt.signatures.length });
    const rlp = decodeGroupDurableReceiptRlp(got.groupDurableReceiptRlp!);
    expect((await verifyGroupDurableReceipt(rlp, committee, opts)).valid).toBe(true);

    // The check still refuses: a forged signature read the same way fails on that signature.
    answers.ddb_submitSignedOp = servedReceipt(FORGED);
    const bad = await ddb().submitSignedOpDetailed(prepared, '0x01', { groupDurableReceipt: true });
    const refused = await verifyGroupDurableReceipt(bad.groupDurableReceipt!, committee);
    expect(refused.valid).toBe(false);
    expect(refused.reason).toMatch(/does not verify/);
  });

  test('resolveHostGroup checks the record it is served, storageBytes included', async () => {
    const served = {
      epoch: 7, rootBlock: 107, stateRoot: hash('11'), labels: [], validatorId: 7,
      recordHash: '0x7547ce378a16794cc9830a74186509199909f1c25c406cebbc4abc39a54b412a', record: RECORD,
      root: hash('22'), rootSeq: 3, operatorId: hash('0a'), regions: ['ap-south-1', 'eu-west-1'],
      consensusKeyHash: '0x084005a289eba121b5a1eb8557799d3bc35acfc91ec67bdb1903e5c5c1047ed0',
      storageBytes: '0x40000000000', ramBytes: '0x1000', bond: '0xde0b6b3a7640001', minimumBond: '0x1',
      prices: { gbEpoch: '0xe8d4a51000', vcpuHour: '0x0', gpuHour: '0x0', gbEgress: '0x0', perCommit: '0x1' },
      bondContract: '0xb0d5000000000000000000000000000000000001', payoutAddress: '0x9a40000000000000000000000000000000000007',
      endpointDirectory: '0xe9d1000000000000000000000000000000000001', endpointsBlock: 0, endpoints: [],
    };
    answers = { ddb_resolveHostGroup: served };
    const got = await ddb().resolveHostGroup(7);
    expect(got.record).toBe(RECORD);
    expect(got.storageBytes).toBe('4398046511104'); // a quantity: decimal, like every other one
    expect(got.bond).toBe('1000000000000000001');
    answers = { ddb_resolveHostGroup: { ...served, storageBytes: '0x40000000001' } };
    await expect(ddb().resolveHostGroup(7)).rejects.toThrow(/storageBytes/);
  });

  test('providerClaim returns the bytes that hash to claimHash', async () => {
    const claim = '0x' + Buffer.from('a provider claim, not a multiple of 32 bytes').toString('hex');
    const claimHash = '0x' + Buffer.from(keccak_256(Buffer.from(claim.slice(2), 'hex'))).toString('hex');
    answers = { ddb_providerClaim: { validatorId: 7, claimHash, claim, block: 9, txHash: hash('33'), decodeStatus: 'ok' } };
    const got = await ddb().providerClaim(7);
    expect('0x' + Buffer.from(keccak_256(Buffer.from(got.claim.slice(2), 'hex'))).toString('hex')).toBe(got.claimHash);
  });

  test('quotePlacement calldata and getStateAcc lanes are bytes, the sizes beside them quantities', async () => {
    const acc = '0x00ff' + 'ab'.repeat(2046);
    answers = {
      ddb_quotePlacement: { totalBytes: '0x3000', placeArgs: { members: [1, 2], replicaBytes: '0x1000', calldata: '0x12345678' } },
      ddb_getStateAcc: { acc, sum: hash('44'), ops: '0x10' },
    };
    const quote = await ddb().quotePlacement({ contract: addr('01'), owner: addr('02'), replicaBytes: 4096 });
    expect(quote).toEqual({ totalBytes: '12288', placeArgs: { members: [1, 2], replicaBytes: '4096', calldata: '0x12345678' } });
    answers.ddb_quotePlacement = { placeArgs: { calldata: '0x' } }; // what a V2 target answers, as documented
    expect((await ddb().quotePlacement({ contract: addr('01'), owner: addr('02'), replicaBytes: 1 })).placeArgs.calldata).toBe('0x');
    expect(await ddb().getStateAcc('c_x')).toEqual({ acc, sum: hash('44'), ops: '16' });
  });

  test('a contract\'s rows come back as the node rendered them, on every row-returning read', async () => {
    // bytea is 0x-hex (NEC-164), text is text, integers are JSON numbers. '0x10' as text must not become '16'.
    const rows = [{ id: 1, blob: '0x0001', empty: '0x', text: '0x10', odd: '0xnot hex', j: { a: '0x1' }, n: null }];
    for (const m of ['ddb_select', 'ddb_query', 'ddb_callReadProcedure', 'ddb_signedSelect', 'ddb_signedCallReadProcedure',
      'ddb_tokenSelect', 'ddb_tokenCallReadProcedure']) answers[m] = rows;
    answers.ddb_selectVersioned = { rows, dataVersion: '0x10', servedVersion: '0x11', columns: [{ name: 'id', type: 'int8' }] };
    const signer = { getAddress: () => addr('05'), getPublicKey: () => new Uint8Array(2592), signDdbHash: () => new Uint8Array(4627) };
    const d = ddb();
    const token: any = { chainId: '0xa0a' };
    const read = await Promise.all([
      d.select('c_x', 't'), d.query('c_x', 't'), d.callReadProcedure('c_x', 'p'),
      d.signedSelect(signer, 'c_x', 't', {}, { chainId: 2570 }), d.signedCallReadProcedure(signer, 'c_x', 'p', [], { chainId: 2570 }),
      d.tokenSelect(token, 't'), d.tokenCallReadProcedure(token, 'p'),
    ]);
    for (const r of read) expect(r).toEqual(rows);
    expect(Array.from(ddbByteaFromRow((read[0] as any)[0].blob))).toEqual([0, 1]);
    const v = await d.selectVersioned('c_x', 't');
    expect(v).toEqual({ rows, dataVersion: '16', servedVersion: '17', columns: [{ name: 'id', type: 'int8' }] });
    expect(d.readFloor).toBe('17');
  });

  test('a contract definition comes back as it was deployed', async () => {
    const info = { contracts: [{ db_name: 'c_x', contract_name: '0x10', versions: [{ spec_json: { columns: [{ default: '0x00' }] } }] }] };
    answers = { ddb_getSchema: info };
    expect(await ddb().getSchema(addr('01'))).toEqual(info);
  });

  test('a transaction keeps its input, public key and signature', async () => {
    const pubKey = '0x' + 'a1'.repeat(2592);
    const signature = '0x' + 'b2'.repeat(4627);
    answers = { eth_getTransactionByHash: { hash: hash('01'), input: '0x0a', pubKey, signature, value: '0x10', nonce: '0x2', sigVersion: '0x2' } };
    expect(await provider().getTransactionByHash(hash('01')))
      .toEqual({ hash: hash('01'), input: '0x0a', pubKey, signature, value: '16', nonce: '2', sigVersion: '2' });
    answers = { eth_getTransactionByHash: { input: '0x', value: '0x0' } }; // a plain transfer
    expect(await provider().getTransactionByHash(hash('01'))).toEqual({ input: '0x', value: '0' });
    answers = { eth_signTransaction: { raw: '0xf86b', tx: { input: '0x0102', signature, sigVer: '0x2' }, fields: { data: '0x0102', value: '0x1' } } };
    expect(await provider().signTransaction({}))
      .toEqual({ raw: '0xf86b', tx: { input: '0x0102', signature, sigVer: '2' }, fields: { data: '0x0102', value: '1' } });
  });

  test('event data decodes, whatever its length, and reaches a polling Contract listener', async () => {
    const abi = ['event Moved(address indexed who, uint256 amount, string memo)', 'event Ping(address indexed who)'];
    const iface = new Interface(abi);
    const moved = iface.encodeEventLog('Moved', [addr('07'), 5, 'hello']);
    const ping = iface.encodeEventLog('Ping', [addr('07')]);
    expect(ping.data).toBe('0x');
    const at = { address: addr('01'), blockNumber: '0x2', logIndex: '0x0', transactionHash: hash('01'), removed: false };
    answers = { eth_getLogs: [{ ...at, ...moved }, { ...at, ...ping }] };
    const logs = await provider().getLogs({ address: addr('01') });
    expect(iface.parseLog(logs[0])!.args.memo).toBe('hello');
    expect(iface.parseLog(logs[1])!.name).toBe('Ping');
    expect(logs[0].blockNumber).toBe('2');

    // contract.events drops a log it cannot parse without a word, so on 3.3.0 neither event ever arrived.
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    answers.eth_blockNumber = '0x1';
    // Hand the logs out once: the poller's ticks can overlap when a reply is slower than the interval, and it
    // then delivers a log twice (3.3.0 too). That is not what this test is about.
    const batches = [answers.eth_getLogs];
    Object.defineProperty(answers, 'eth_getLogs', { get: () => batches.shift() ?? [] });
    const contract = new Contract(addr('01'), abi, provider());
    const stream = contract.events.Moved({ pollingInterval: 20 });
    const seen: any[] = [];
    stream.on('data', (e: any) => seen.push(e.returnValues));
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 20));
    };
    await until(() => calls.some((c) => c.method === 'eth_blockNumber'));
    answers.eth_blockNumber = '0x2';
    await until(() => seen.length >= 2);
    await stream.stop();
    jest.restoreAllMocks();
    expect(seen.map((r) => r.memo ?? 'ping')).toEqual(['hello', 'ping']);
  });

  test('a receipt keeps its bloom and its logs\' data; a block its extraData', async () => {
    const logsBloom = '0x' + '00'.repeat(255) + '01';
    answers = {
      eth_getTransactionReceipt: { status: '0x1', gasUsed: '0x5208', logsBloom, logs: [{ data: '0x' + '01'.repeat(96), logIndex: '0x3' }] },
      eth_getBlockByNumber: { number: '0x10', extraData: '0x', logsBloom, transactions: [{ input: '0x01', gas: '0x1' }] },
    };
    expect(await provider().getTransactionReceipt(hash('01')))
      .toEqual({ status: '1', gasUsed: '21000', logsBloom, logs: [{ data: '0x' + '01'.repeat(96), logIndex: '3' }] });
    expect(await provider().getBlockByNumber('latest', true))
      .toEqual({ number: '16', extraData: '0x', logsBloom, transactions: [{ input: '0x01', gas: '1' }] });
  });

  test('getCode and call answer bytes even when they are short or empty', async () => {
    answers = { eth_getCode: '0x', eth_call: '0x' };
    expect(await provider().getCode(addr('01'))).toBe('0x');
    expect(await provider().call({ to: addr('01') })).toBe('0x');
    const c = new Contract(addr('01'), ['function f() view returns (uint256)'], provider());
    await expect(c.methods.f().call()).rejects.toThrow(/returned no data/);
    answers = { eth_getCode: '0x6001' };
    expect(await provider().getCode(addr('01'))).toBe('0x6001');
  });

  test('a filter id goes back to the node unchanged', async () => {
    const id = '0xf0e1d2c3b4a5968778695a4b3c2d1e0f';
    answers = { eth_newFilter: id, eth_newBlockFilter: id, eth_newPendingTransactionFilter: id, eth_getFilterChanges: [] };
    const p = provider();
    for (const made of [await p.newFilter({}), await p.newBlockFilter(), await p.newPendingTransactionFilter()]) {
      await p.getFilterChanges(made);
      expect(calls[calls.length - 1]).toEqual({ method: 'eth_getFilterChanges', params: [id] });
    }
  });

  test('batchRpc applies each call\'s own rule', async () => {
    answers = { eth_getCode: '0x6001', eth_blockNumber: '0x10', ddb_select: [{ text: '0x10' }] };
    expect(await provider().batchRpc([{ method: 'eth_getCode' }, { method: 'eth_blockNumber' }, { method: 'ddb_select' }, { method: 'nope' }]))
      .toEqual(['0x6001', exactNumbers ? '16' : 16, [{ text: '0x10' }], { error: expect.objectContaining({ code: -32601 }) }]);
  });

  test('a field this SDK does not know is kept when it is too long to be a number, or is not hex at all', async () => {
    const long = '0x' + '01'.repeat(33);
    answers = { new_method: { later: long, label: '0xlabel', n: '0x10' } };
    expect(await provider().send('new_method')).toEqual({ later: long, label: '0xlabel', n: '16' });
  });
});

describe('quantities keep the shape 3.3.0 gave them', () => {
  test('object fields are exact decimal strings', async () => {
    const tx = { blockNumber: '0x10', gas: '0x5208', gasPrice: '0x3b9aca00', nonce: '0x0', transactionIndex: '0x1',
      value: '0xde0b6b3a7640001', type: '0x0', chainId: '0xa0a', sigVersion: '0x2', hash: hash('01'), from: addr('02'), to: null };
    const block = { number: '0x10', nonce: '0x0000000000000000', difficulty: '0x0', size: '0x220', gasLimit: '0xffffffffffff',
      gasUsed: '0x0', timestamp: '0x6a0e5d00', timestampNano: '0x18b0f2c3d4e5f600', hash: hash('01'), uncles: [] };
    const commit = { txHash: hash('01'), status: 'applied', blockNumber: '0x10', readToken: '0x10', durable: true, durableBlockNumber: '0x10' };
    answers = { eth_getTransactionByHash: tx, eth_getBlockByNumber: block, ddb_getCommitStatus: commit,
      eth_getTransactionReceipt: { status: '0x0', cumulativeGasUsed: '0x5208', contractAddress: null, type: '0x0' } };
    const p = new Provider(url);
    expect(await p.getTransactionByHash(hash('01'))).toEqual({ ...tx, blockNumber: '16', gas: '21000', gasPrice: '1000000000', nonce: '0',
      transactionIndex: '1', value: '1000000000000000001', type: '0', chainId: '2570', sigVersion: '2' });
    // The block nonce is eight bytes on the wire and always zero on NCOG. It stays '0', as in every release so far.
    expect(await p.getBlockByNumber('latest')).toEqual({ ...block, number: '16', nonce: '0', difficulty: '0', size: '544',
      gasLimit: '281474976710655', gasUsed: '0', timestamp: '1779326208', timestampNano: '1779188775715730944' });
    expect(await p.getTransactionReceipt(hash('01'))).toEqual({ status: '0', cumulativeGasUsed: '21000', contractAddress: null, type: '0' });
    expect(await new Ddb(p).getCommitStatus(hash('01'))).toEqual({ ...commit, blockNumber: '16', readToken: '16', durableBlockNumber: '16' });
  });

  test('a top-level quantity is a number, or an exact string with exactNumbers', async () => {
    answers = { eth_blockNumber: '0x10', eth_gasPrice: '0x3b9aca00', eth_chainId: '0xa0a', eth_getTransactionCount: '0x0', eth_estimateGas: '0x5208' };
    const p = new Provider(url);
    expect([await p.getBlockNumber(), await p.getGasPrice(), await p.getChainId(), await p.getTransactionCount(addr('01')), await p.estimateGas({})])
      .toEqual([16, 1000000000, 2570, 0, 21000]);
    expect(await new Provider(url, { exactNumbers: true }).send('eth_blockNumber')).toBe('16');
  });

  test('normalizeResponse and normalizeHexField called by hand, with no method, read short hex as a quantity', () => {
    expect(normalizeResponse('0x2a')).toBe(42);
    expect(normalizeResponse('0x')).toBe('0x');
    expect(normalizeResponse({ amount: '0x', n: '0x2a' })).toEqual({ amount: '0', n: '42' });
    expect(normalizeHexField('foo', '0x2a')).toBe('42');
  });
});
