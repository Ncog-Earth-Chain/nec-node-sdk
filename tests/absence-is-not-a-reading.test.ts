// Three more places where the SDK answered a question it had not been able to ask. All three were
// CONFIRMED by the 2026-12-24 consumer sweep and left live by the utils.ts fix in 3.2.1 (#17), which
// closed only `normalizeResponse(null) -> {}`.
//
// They are grouped here because they share a shape and not a module: each one took a FAILED READ and
// substituted a value that the next line then used as a measurement.
import axios from 'axios';
import { getAllTransactions, getAllTokens } from '../src/graphql';
import { ContractFactory } from '../src/contract-factory';

jest.mock('axios');
jest.mock('../src/utils', () => ({
  hexToEther: jest.fn((x) => `ether(${x})`),
  hexToDecimalString: jest.fn((x) => `dec(${x})`),
}));

const url = 'http://mock/graphql';

describe('a GraphQL error is not an account with no history', () => {
  afterEach(() => jest.clearAllMocks());

  // GraphQL reports errors with HTTP 200, so axios resolves and the catch block never runs. Both
  // queries used to `return result` -- the raw envelope -- which carries neither txList nor
  // tokenSummaries, so every consumer's `account?.txList?.edges || []` read it as an empty account.
  const ERROR_ENVELOPE = {
    data: {
      data: { account: null },
      errors: [{ message: 'Cannot query field "delegations" on type "Account".' }],
    },
  };

  it('getAllTransactions throws instead of handing back the envelope', async () => {
    (axios.post as jest.Mock).mockResolvedValue(ERROR_ENVELOPE);
    await expect(getAllTransactions({ url, variables: { address: '0xabc', count: 2 } }))
      .rejects.toThrow(/answered HTTP 200 with 1 error/);
  });

  it('names the server\'s own message, so the real cause is not swallowed', async () => {
    (axios.post as jest.Mock).mockResolvedValue(ERROR_ENVELOPE);
    // The incident this guards against was ONE missing field failing the whole document. Without the
    // server's message in the error, the symptom is "no transactions" and the cause is invisible.
    await expect(getAllTransactions({ url, variables: { address: '0xabc', count: 2 } }))
      .rejects.toThrow(/Cannot query field "delegations"/);
  });

  it('getAllTokens throws on the same envelope', async () => {
    (axios.post as jest.Mock).mockResolvedValue(ERROR_ENVELOPE);
    await expect(getAllTokens({ url, variables: { address: '0xabc' } }))
      .rejects.toThrow(/answered HTTP 200 with 1 error/);
  });

  it('throws when the account is simply absent, with no errors array', async () => {
    (axios.post as jest.Mock).mockResolvedValue({ data: { data: {} } });
    await expect(getAllTokens({ url, variables: { address: '0xabc' } }))
      .rejects.toThrow(/without an account object/);
    // account(address:) is non-nullable in the deployed schema, so this cannot be "no such account".
    await expect(getAllTokens({ url, variables: { address: '0xabc' } }))
      .rejects.toThrow(/non-nullable/);
  });

  it('pluralises honestly, because a count in an error message is read as a fact', async () => {
    (axios.post as jest.Mock).mockResolvedValue({
      data: { data: { account: null }, errors: [{ message: 'a' }, { message: 'b' }] },
    });
    await expect(getAllTokens({ url, variables: { address: '0xabc' } }))
      .rejects.toThrow(/with 2 errors: a; b/);
  });

  it('still returns a REAL account, including one with no transactions at all', async () => {
    // An address the chain has never seen comes back as a real Account with zeroed fields. That is a
    // measurement and must keep working -- the point is not to distrust an empty history, it is to
    // distrust an empty history nobody measured.
    (axios.post as jest.Mock).mockResolvedValue({
      data: { data: { account: { txList: { edges: [], pageInfo: { hasNext: false } } } } },
    });
    const got = await getAllTransactions({ url, variables: { address: '0xabc', count: 2 } });
    expect(got.txList.edges).toEqual([]);
    expect(got.txList.pageInfo.hasNext).toBe(false);
  });
});

describe('a failed gas estimate is a refusal, not a gas limit', () => {
  const abi = [{ type: 'constructor', inputs: [], stateMutability: 'nonpayable' }];
  const bytecode = '0x60806040';

  const providerThatCannotEstimate = () => ({
    getTransactionCount: jest.fn().mockResolvedValue(1),
    getGasPrice: jest.fn().mockResolvedValue('0x1'),
    estimateGas: jest.fn().mockRejectedValue(new Error('execution reverted')),
  });

  it('does NOT broadcast a deployment the node said would revert', async () => {
    // The old code set options.gasLimit = 7000000 and carried on. estimateGas failing is the node
    // having EXECUTED the constructor against current state and reported that it reverts; the
    // fallback turned that refusal into a signed, paid-for transaction that reverted on chain and
    // consumed the gas. The caller loses money and is told nothing.
    const provider: any = providerThatCannotEstimate();
    const factory = new ContractFactory(abi, bytecode, provider, undefined);
    await expect(factory.deploy([], { from: '0xdeadbeef00000000000000000000000000000000' }))
      .rejects.toThrow(/was not broadcast/);
  });

  it('repeats the node\'s own reason, and says what to check', async () => {
    const provider: any = providerThatCannotEstimate();
    const factory = new ContractFactory(abi, bytecode, provider, undefined);
    const attempt = factory.deploy([], { from: '0xdeadbeef00000000000000000000000000000000' });
    await expect(attempt).rejects.toThrow(/execution reverted/);
  });

  it('never substitutes the old 7,000,000 default', async () => {
    const provider: any = providerThatCannotEstimate();
    const factory = new ContractFactory(abi, bytecode, provider, undefined);
    const options: Record<string, any> = { from: '0xdeadbeef00000000000000000000000000000000' };
    await expect(factory.deploy([], options)).rejects.toThrow();
    // The exact number that used to be written into the transaction. If this ever reappears, the
    // deployment is being priced by a constant rather than by the chain.
    expect(options.gasLimit).toBeUndefined();
  });

  it('still lets a caller deploy with an EXPLICIT gasLimit, without estimating', async () => {
    // The refusal must not take away the deliberate override -- it only removes the silent one.
    const provider: any = providerThatCannotEstimate();
    const factory = new ContractFactory(abi, bytecode, provider, undefined);
    await expect(
      factory.deploy([], { from: '0xdeadbeef00000000000000000000000000000000', gasLimit: 7000000 }),
    ).rejects.not.toThrow(/was not broadcast/);
    // estimateGas is not even consulted when the caller priced it themselves.
    expect(provider.estimateGas).not.toHaveBeenCalled();
  });
});

describe('block 0 is not the head of the chain', () => {
  // EventStream.startPolling used to `catch { this.lastBlockNumber = 0 }`. Zero is not a fallback
  // here, it is a WATERMARK: the next tick computes fromBlock = lastBlockNumber + 1 and asks for logs
  // from block 1 to head, re-emitting the contract's ENTIRE event history as live 'data' events. A
  // subscriber that credits a deposit or fires a notification per event does all of it again.
  const makeStream = (getBlockNumber: jest.Mock) => {
    const { EventStream } = require('../src/contract');
    const contract: any = {
      abiInterface: { getEvent: jest.fn().mockReturnValue({ format: () => 'MyEvent()', topicHash: '0xtopic' }) },
      address: '0xabc',
      provider: { getBlockNumber, getLogs: jest.fn().mockResolvedValue([]) },
    };
    return new EventStream(contract, 'MyEvent', {});
  };

  afterEach(() => jest.useRealTimers());

  it('reports the failure and does not start polling', async () => {
    const getBlockNumber = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const stream = makeStream(getBlockNumber);
    const errors: Error[] = [];
    stream.on('error', (e: Error) => errors.push(e));

    await stream.startPolling({}, { parseLog: jest.fn() });

    expect(errors).toHaveLength(1);
    expect(errors[0].message).toMatch(/event polling was not started/);
    expect(errors[0].message).toMatch(/ECONNREFUSED/);
    // The consequence has to be stated, or the next person restores the zero as a convenience.
    expect(errors[0].message).toMatch(/entire event history/);
  });

  it('never arms the interval, which is what actually prevents the replay', async () => {
    // NOT asserted here: `lastBlockNumber !== 0`. The field is declared `lastBlockNumber: number = 0`,
    // so it is 0 before startPolling is ever called -- an assertion on it would pass whatever the
    // code did, which is the kind of check that looks like protection and is not. (The old
    // `this.lastBlockNumber = 0` in the catch was itself a no-op on the field; the damage came from
    // setInterval then being armed with that watermark.)
    //
    // So the property that matters is that the timer is never created and usePolling is back to
    // false. startPolling sets usePolling = true at its top, before the try, so the fix has to put it
    // back -- otherwise the object reports itself as polling when it is not.
    const getBlockNumber = jest.fn().mockRejectedValue(new Error('timeout'));
    const stream = makeStream(getBlockNumber);
    stream.on('error', () => {});
    await stream.startPolling({}, { parseLog: jest.fn() });
    expect(stream.usePolling).toBe(false);
    expect(stream.pollingInterval).toBeFalsy();
    // And no further height read was attempted, i.e. no tick ran.
    expect(getBlockNumber).toHaveBeenCalledTimes(1);
  });

  it('starts normally from a real height', async () => {
    const getBlockNumber = jest.fn().mockResolvedValue(77394);
    const stream = makeStream(getBlockNumber);
    const errors: Error[] = [];
    stream.on('error', (e: Error) => errors.push(e));
    await stream.startPolling({}, { parseLog: jest.fn() });
    expect(errors).toHaveLength(0);
    expect(stream.lastBlockNumber).toBe(77394);
    expect(stream.usePolling).toBe(true);
    stream.unsubscribe?.();
    if (stream.pollingInterval) clearInterval(stream.pollingInterval);
  });

  it('a REAL height of 0 -- a genuinely empty chain -- is still accepted', async () => {
    // The fix must refuse an unread height, not the number zero. A fresh chain really is at 0.
    const getBlockNumber = jest.fn().mockResolvedValue(0);
    const stream = makeStream(getBlockNumber);
    const errors: Error[] = [];
    stream.on('error', (e: Error) => errors.push(e));
    await stream.startPolling({}, { parseLog: jest.fn() });
    expect(errors).toHaveLength(0);
    expect(stream.lastBlockNumber).toBe(0);
    expect(stream.usePolling).toBe(true);
    if (stream.pollingInterval) clearInterval(stream.pollingInterval);
  });
});
