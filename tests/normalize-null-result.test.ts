// A JSON-RPC `result: null` must survive as null, because it is the node saying "this does not
// exist / not yet" -- not "this exists and is empty".
//
// THE DEFECT THIS REPLACES. normalizeResponse opened with `if (resp === null) return {};`, so:
//   - every Provider method declared `| null` (getBlockByNumber, getBlockByHash,
//     getTransactionByHash, getTransactionReceipt) could never actually return null;
//   - {} is truthy, so the idiomatic `if (receipt) ... else keepPolling()` stopped on the first
//     poll -- including in the SDK's OWN examples/send-transaction.ts waitForReceipt;
//   - key-registry.ts's `if (!hb || !fb) throw 'block N not found'` was a refusal that could not
//     fire, and the caller got a type complaint from toNum instead of the real reason.
//
// Measured against the live endpoint before the fix:
//   POST https://chain-api-test.ncog.com/rpc eth_getTransactionReceipt(<unknown hash>)
//     -> {"jsonrpc":"2.0","id":1,"result":null}
// so this is the shape a real node really sends, not a constructed one.
import { normalizeResponse } from '../src/utils';
import { Provider } from '../src/provider';

describe('a null result is absence, not an empty object', () => {
  it('returns null at the top level', () => {
    expect(normalizeResponse(null)).toBeNull();
  });

  it('returns null inside an array, where typeof null === "object" used to route it back in', () => {
    // Pre-fix this was [{}, '0x1'] -- the array branch tests `typeof v === 'object'`, which is true
    // for null, so each null entry went back through normalizeResponse and came out {}.
    //
    // The '0x1' is asserted UNCHANGED, as measured. The array branch only recurses into objects, so
    // a bare quantity sitting directly in an array is not converted at all. That differs from both
    // of the other two positions and is pre-existing behaviour, not something this change touches;
    // it is asserted as measured rather than as the function's name suggests.
    expect(normalizeResponse([null, '0x1'])).toEqual([null, '0x1']);
    expect(normalizeResponse([null, null])).toEqual([null, null]);
  });

  it('still returns null inside an object, which was already correct and must not regress', () => {
    // Note the type of `b`: a quantity in an OBJECT FIELD becomes a decimal STRING ('1'), while the
    // same quantity at the top level becomes a NUMBER (1) -- see the assertion below. Measured, and
    // left alone: this change is about null, and quietly altering quantity types in the same commit
    // would make a published-SDK regression impossible to attribute.
    expect(normalizeResponse({ a: null, b: '0x1' })).toEqual({ a: null, b: '1' });
    expect(normalizeResponse('0x1')).toBe(1);
  });

  it('does not confuse null with the other falsy results the provider deliberately preserves', () => {
    // provider.ts passes `result` through even when it is legitimately falsy. These are NOT absence
    // and must keep their own identity.
    expect(normalizeResponse(false)).toBe(false);
    expect(normalizeResponse(true)).toBe(true);
    expect(normalizeResponse('0x0')).toBe(0);
    expect(normalizeResponse('')).toBe('');
    expect(normalizeResponse({})).toEqual({});
    // The decisive pair: an empty object and an absent value must not be the same value any more.
    expect(normalizeResponse(null)).not.toEqual(normalizeResponse({}));
  });
});

describe('Provider surfaces a null result as null, end to end', () => {
  // The shipped method bodies are called with a stub receiver rather than a constructed Provider.
  // Constructing one opens a real transport (provider.ts also arms a setInterval on one path), and
  // jest then reports "a worker process has failed to exit gracefully" -- a teardown leak introduced
  // by the test, which would be a new false signal in this suite. `.call` runs the same shipped code
  // without it, and still proves the whole path: rpc -> normalizeResponse -> the declared `| null`.
  const answering = (result: unknown) => ({
    rpc: async () => {
      const response: any = { jsonrpc: '2.0', id: 1, result };
      // Mirror provider.ts's own branch: use `result` when the key is present, even if falsy.
      return normalizeResponse('result' in response ? response.result : response, {});
    },
  });

  it('getTransactionReceipt returns null for a transaction that is not mined', async () => {
    const receipt = await (Provider.prototype.getTransactionReceipt as any).call(
      answering(null), '0x' + '11'.repeat(32));
    expect(receipt).toBeNull();
  });

  it('getBlockByNumber returns null, so a "block not found" guard can fire', async () => {
    // key-registry.ts:  if (!hb || !fb) throw new Error(`block N not found -- cannot measure ...`)
    // Pre-fix that guard could not fire: {} is truthy, so execution fell through to toNum, which
    // threw `block N timestamp: expected a number, got undefined` -- a true report under the wrong
    // heading. The real fact was that the block was not found.
    const hb = await (Provider.prototype.getBlockByNumber as any).call(answering(null), '0x1', false);
    expect(hb).toBeNull();
    expect(!hb).toBe(true);
  });

  it('getTransactionByHash and getBlockByHash honour their declared `| null` too', async () => {
    expect(await (Provider.prototype.getTransactionByHash as any).call(answering(null), '0xabc')).toBeNull();
    expect(await (Provider.prototype.getBlockByHash as any).call(answering(null), '0xabc', false)).toBeNull();
  });

  it('a poll loop written the documented way waits instead of stopping on the first try', async () => {
    // This is examples/send-transaction.ts waitForReceipt, reduced. Pre-fix it returned {} on
    // attempt 1 and the caller believed the transaction was mined.
    const mined = { status: '0x1', contractAddress: null };
    let calls = 0;
    const stub = {
      rpc: async () => {
        calls += 1;
        return normalizeResponse(calls < 3 ? null : mined, {});
      },
    };
    let receipt: any = null;
    for (let i = 0; i < 10; i++) {
      receipt = await (Provider.prototype.getTransactionReceipt as any).call(stub, '0xabc');
      if (receipt) break;
    }
    expect(calls).toBe(3);            // it actually waited
    expect(receipt).not.toBeNull();
    expect(receipt.status).toBe('1'); // and the field was still normalized (a field -> string)
    expect(receipt.contractAddress).toBeNull(); // the null INSIDE the receipt also survives
  });

  it('THE MUTANT: restoring `return {}` breaks every assertion above', () => {
    // Model the pre-fix function so this file cannot pass against the behaviour it exists to stop.
    const preFix = (resp: unknown) => (resp === null ? {} : normalizeResponse(resp, {}));
    const receipt: any = preFix(null);
    expect(receipt).not.toBeNull();   // which is exactly the bug
    expect(Boolean(receipt)).toBe(true);
    // A poll loop given the pre-fix value stops immediately with an empty receipt.
    expect(receipt.status).toBeUndefined();
    expect(preFix(null)).not.toEqual(normalizeResponse(null, {}));
  });
});
