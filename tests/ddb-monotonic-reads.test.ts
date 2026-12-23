// DB-09 (NEC-198) monotonic reads in the SDK: the client carries `servedVersion` forward so a later
// read cannot be served data older than one it has already been shown.
//
// WHAT WAS WRONG, because the node was not. A read carries `minVersion`, the OCC lower bound, and the
// node honours it exactly: every row it returns reflects at least that block. That bounds
// read-your-WRITES and says nothing about read-MONOTONICITY. So two successive reads carrying the same
// token, landing on two different ingress nodes, can straddle a write and go backwards -- the second
// answer older than the first, with every read inside contract. Measured live on 2026-12-21 (F-NET-1,
// `docs/findings/fnet1-reads-went-backwards-2026-12-21.md`); the node documents the defence in terms
// (ethapi/ddb_read_consistency.go): a SECOND number, carried forward.
//
// Until this change the SDK carried neither number -- `servedVersion` was not even in the result type --
// so every dApp built on it was exactly the client that contract warns about.
//
// No live node: provider.send is mocked, and the assertions are on the params the SDK SENDS, because
// that is the whole behaviour. A test that only checked the rows came back would pass against the
// broken version.
import { Ddb, DDB_READ_DEADLINE_CODE } from '../src/ddb';
import type { DdbSigner } from '../src/ddb';

function mock(responses: Record<string, any[]>, options?: any) {
  const sent: { method: string; params: any[] }[] = [];
  const provider: any = {
    send: (method: string, params: any[]) => {
      sent.push({ method, params });
      const q = responses[method];
      return Promise.resolve(q && q.length > 1 ? q.shift() : q?.[0]);
    },
  };
  return { ddb: new Ddb(provider, options), sent };
}

const rowsAt = (served: string, data = served) => ({ rows: [{ id: 1 }], dataVersion: data, servedVersion: served });

describe('DB-09: the client carries servedVersion forward', () => {
  it('a versioned read publishes servedVersion, and the SDK now types it', async () => {
    const { ddb } = mock({ ddb_selectVersioned: [rowsAt('0x15', '0x12')] });
    const v = await ddb.selectVersioned('s', 't');
    // Both numbers, and they are NOT the same number: dataVersion is the lower bound (the OCC read
    // version is built from it), servedVersion the upper bound on the rows.
    expect(v.dataVersion).toBe('0x12');
    expect(v.servedVersion).toBe('0x15');
  });

  it('the NEXT read is floored at the servedVersion of the last one, on every read method', async () => {
    const { ddb, sent } = mock({
      ddb_selectVersioned: [rowsAt('0x15')],
      ddb_select: [[]],
      ddb_query: [[]],
      ddb_callReadProcedure: [[]],
    });
    await ddb.selectVersioned('s', 't');
    expect(ddb.readFloor).toBe('21'); // 0x15

    await ddb.select('s', 't', { limit: 5 });
    await ddb.query('s', 't');
    await ddb.callReadProcedure('s', 'p', ['1']);

    // 0x15 on the wire: the node parses minVersion as a hex quantity.
    expect(sent[1]).toEqual({ method: 'ddb_select', params: ['s', 't', { limit: 5, minVersion: '0x15' }] });
    expect(sent[2]).toEqual({ method: 'ddb_query', params: ['s', 't', 100, { minVersion: '0x15' }] });
    expect(sent[3]).toEqual({ method: 'ddb_callReadProcedure', params: ['s', 'p', ['1'], { minVersion: '0x15' }] });
  });

  it('the floor only ever rises, so a node that answers from further behind cannot lower it', async () => {
    const { ddb, sent } = mock({
      ddb_selectVersioned: [rowsAt('0x15'), rowsAt('0x09'), rowsAt('0x20')],
      ddb_select: [[]],
    });
    await ddb.selectVersioned('s', 't');
    expect(ddb.readFloor).toBe('21');

    // A second node reports a LOWER servedVersion. Accepting it would reintroduce exactly the
    // backwards read this exists to prevent, so it is ignored rather than applied.
    await ddb.selectVersioned('s', 't');
    expect(ddb.readFloor).toBe('21');

    await ddb.selectVersioned('s', 't');
    expect(ddb.readFloor).toBe('32'); // 0x20

    await ddb.select('s', 't');
    expect(sent[3].params[2]).toEqual({ minVersion: '0x20' });
  });

  it('a commit raises the floor too, so a read on another node cannot miss the write just made', async () => {
    const { ddb, sent } = mock({
      ddb_getCommitStatus: [{ txHash: '0x01', status: 'applied', blockNumber: '0x30', readToken: '0x30', durable: true, durableBlockNumber: '0x30' }],
      ddb_select: [[]],
    });
    const out = await ddb.waitForCommitted('0x01', { intervalMs: 1, timeoutMs: 5000 });
    expect(out.readToken).toBe('0x30');
    expect(ddb.readFloor).toBe('48');

    await ddb.select('s', 't');
    expect(sent[1].params[2]).toEqual({ minVersion: '0x30' });
  });

  it('an EXPLICIT minVersion always wins, including an explicit 0 -- that is the per-call escape', async () => {
    const { ddb, sent } = mock({ ddb_selectVersioned: [rowsAt('0x15')], ddb_select: [[], []] });
    await ddb.selectVersioned('s', 't');

    // Higher than the floor: the caller knows something the session does not.
    await ddb.select('s', 't', { minVersion: '0x99' });
    expect(sent[1].params[2]).toEqual({ minVersion: '0x99' });

    // Explicit 0 means "no floor", and it has to work while the session floor is high -- otherwise
    // there is no way out of a floor that has gone too far ahead for one particular read.
    await ddb.select('s', 't', { minVersion: 0 });
    expect(sent[2].params[2]).toEqual({ minVersion: '0x0' });
  });

  it('setReadFloor shares one session across two clients, and refuses to go backwards', async () => {
    const { ddb, sent } = mock({ ddb_select: [[]] });
    expect(ddb.readFloor).toBeUndefined();

    ddb.setReadFloor('0x15');
    expect(ddb.readFloor).toBe('21');
    ddb.setReadFloor('0x09'); // lower: ignored, not applied
    expect(ddb.readFloor).toBe('21');
    ddb.setReadFloor(40); // a decimal number, as a Provider-normalized result gives it
    expect(ddb.readFloor).toBe('40');

    await ddb.select('s', 't');
    expect(sent[0].params[2]).toEqual({ minVersion: '0x28' });

    ddb.resetReadFloor();
    expect(ddb.readFloor).toBeUndefined();
  });

  it('monotonicReads:false opts out completely, and sends exactly what the SDK sent before', async () => {
    const { ddb, sent } = mock(
      { ddb_selectVersioned: [rowsAt('0x15')], ddb_select: [[]], ddb_query: [[]], ddb_callReadProcedure: [[]] },
      { monotonicReads: false },
    );
    await ddb.selectVersioned('s', 't');
    await ddb.select('s', 't');
    await ddb.query('s', 't');
    await ddb.callReadProcedure('s', 'p', ['1']);

    expect(sent[1]).toEqual({ method: 'ddb_select', params: ['s', 't', {}] });
    expect(sent[2]).toEqual({ method: 'ddb_query', params: ['s', 't', 100] });
    expect(sent[3]).toEqual({ method: 'ddb_callReadProcedure', params: ['s', 'p', ['1']] });
  });

  it('with no floor yet, an old call sends exactly the parameters it always did', async () => {
    const { ddb, sent } = mock({ ddb_query: [[]], ddb_callReadProcedure: [[]], ddb_select: [[]] });
    await ddb.query('s', 't');
    await ddb.callReadProcedure('s', 'p', ['1']);
    await ddb.select('s', 't');
    // No fourth parameter at all, not a null and not an empty token object: the back-compat property
    // the DB-03 tests already assert, re-asserted here because this change is the one that could
    // break it.
    expect(sent[0].params).toEqual(['s', 't', 100]);
    expect(sent[1].params).toEqual(['s', 'p', ['1']]);
    expect(sent[2].params).toEqual(['s', 't', {}]);
  });

  it('a node that answers without servedVersion falls back to dataVersion instead of throwing', async () => {
    // An older node (pre-DB-09), or a shape the Provider normalized differently. Two things must hold.
    //
    // It must not become a thrown error -- that was always the point. And `servedVersion` is typed
    // NON-OPTIONAL, so the result must actually carry it: returning the node's answer raw promised a
    // field the implementation tolerated the absence of, making `BigInt(v.servedVersion)` a TypeError
    // on a path tsc called total.
    //
    // dataVersion is the right fallback and the safe direction: it is the answering node's applied
    // frontier, so every row returned DOES reflect at least that block -- the client has genuinely
    // been shown it. servedVersion is the upper bound, so a floor built from the lower one is
    // conservative: it rises less than it could and can never pin a read to a block the client was
    // never shown.
    const { ddb } = mock({ ddb_selectVersioned: [{ rows: [], dataVersion: '0x5' }] });
    const v = await ddb.selectVersioned('s', 't');
    expect(v.servedVersion).toBe('0x5');
    expect(ddb.readFloor).toBe('5');
  });

  it('a node that answers with a MALFORMED servedVersion still does not throw, and banks no floor', async () => {
    // The tolerance this file originally pinned, kept where it actually belongs: an unparsable value
    // (not merely an absent one) must leave a successful read successful and the floor untouched.
    const { ddb } = mock({ ddb_selectVersioned: [{ rows: [], dataVersion: '0x5', servedVersion: 'not-a-block' }] });
    await expect(ddb.selectVersioned('s', 't')).resolves.toBeDefined();
    expect(ddb.readFloor).toBeUndefined();
  });

  it('the OCC read version is NOT raised to servedVersion -- that would be the opposite defect', async () => {
    // dataVersion is the lower bound and the number an optimistic transaction's readVersion is built
    // from. Reporting a version ABOVE what was read admits a transaction consensus must refuse
    // (gossip/ddb txnReadVerdict), so the floor must never be written back into dataVersion.
    const { ddb } = mock({ ddb_selectVersioned: [rowsAt('0x15', '0x12')] });
    const v = await ddb.selectVersioned('s', 't');
    expect(v.dataVersion).toBe('0x12');
    expect(v.dataVersion).not.toBe(v.servedVersion);
    // The floor came from servedVersion, and dataVersion is untouched by it.
    expect(ddb.readFloor).toBe('21');
  });
});

// ---------------------------------------------------------------------------------------------
// The gaps an adversarial review of this change found (2026-12-23). Every test below exists because
// a mutant survived the suite as it stood, or because a claim in the commit message had no test at
// all. They are grouped by what they pin, not by method.
// ---------------------------------------------------------------------------------------------

const stubSigner = (): DdbSigner => ({
  getAddress: () => '0x0000000000000000000000000000000000000001',
  getPublicKey: () => new Uint8Array([1]),
  signDdbHash: () => new Uint8Array([9, 9]),
});

describe('DB-09: the floor reaches the read methods the first round of tests never touched', () => {
  // Claim 3 said "every read method sends that floor". That was TRUE in the code and PROVEN for only
  // three of the eight entry points: select, query and callReadProcedure. Mutating the floor
  // injection out of any of the other five left the whole suite green.

  it('tokenSelect and tokenCallReadProcedure carry the floor', async () => {
    const { ddb, sent } = mock({
      ddb_selectVersioned: [rowsAt('0x15')],
      ddb_tokenSelect: [[]],
      ddb_tokenCallReadProcedure: [[]],
    });
    await ddb.selectVersioned('s', 't');
    // A PUBLIC capability token: the private variant is the one with a `format` key, and it needs
    // authenticated routing this test deliberately does not configure.
    const token: any = { contract: '0xc0', table: 't', expires: 1 };
    await ddb.tokenSelect(token, 't', { limit: 2 } as any);
    await ddb.tokenCallReadProcedure(token, 'p', ['1']);
    expect(sent[1].params[2]).toEqual({ limit: 2, minVersion: '0x15' });
    expect(sent[2].params[3]).toEqual({ minVersion: '0x15' });
  });

  it('signedSelect and signedCallReadProcedure carry the floor', async () => {
    const { ddb, sent } = mock({
      ddb_selectVersioned: [rowsAt('0x15')],
      eth_chainId: ['0xa0a'],
      ddb_signedSelect: [[]],
      ddb_signedCallReadProcedure: [[]],
    });
    await ddb.selectVersioned('s', 't');
    await ddb.signedSelect(stubSigner(), 's', 't', { limit: 3 });
    await ddb.signedCallReadProcedure(stubSigner(), 's', 'p', ['1']);
    const sel = sent.find((x) => x.method === 'ddb_signedSelect')!;
    const proc = sent.find((x) => x.method === 'ddb_signedCallReadProcedure')!;
    // The envelope is params[0] and is SIGNED; the floor rides in the unsigned query beside it, which
    // is why injecting it cannot invalidate the signature.
    expect(sel.params[1]).toEqual({ limit: 3, minVersion: '0x15' });
    expect(proc.params.some((x: any) => x && x.minVersion === '0x15')).toBe(true);
  });

  it('selectVersioned is itself floored by the PREVIOUS versioned read, not just the raiser of one', async () => {
    const { ddb, sent } = mock({ ddb_selectVersioned: [rowsAt('0x15'), rowsAt('0x20')] });
    await ddb.selectVersioned('s', 't');
    await ddb.selectVersioned('s', 't');
    expect(sent[1].params[2]).toEqual({ minVersion: '0x15' });
    expect(ddb.readFloor).toBe('32'); // 0x20
  });
});

describe('DB-09: an APPLIED commit raises the floor through every commit API, not just one', () => {
  // The commit message claimed the floor rises from "every readToken a commit reports". It rose in
  // waitForCommitted ONLY -- and the SDK's own docs point callers at getCommitStatus / waitForCommit,
  // while the shipped explorer polls ddb_getCommitStatus directly and never calls waitForCommitted.
  // So the read-your-writes hole stayed open for precisely the callers who hit it. The raise now
  // happens in getCommitStatus, the single funnel all three run through.

  it('getCommitStatus alone raises it, and the next read is floored', async () => {
    const { ddb, sent } = mock({
      ddb_getCommitStatus: [{ status: 'applied', durable: true, readToken: '0x30' }],
      ddb_select: [[]],
    });
    await ddb.getCommitStatus('0xtx');
    expect(ddb.readFloor).toBe('48'); // 0x30
    await ddb.select('s', 't');
    expect(sent[1]).toEqual({ method: 'ddb_select', params: ['s', 't', { minVersion: '0x30' }] });
  });

  it('waitForCommit raises it', async () => {
    const { ddb } = mock({
      ddb_getCommitStatus: [{ status: 'applied', durable: true, readToken: '0x30' }],
    });
    await ddb.waitForCommit('0xtx', { requireDurable: true });
    expect(ddb.readFloor).toBe('48');
  });

  it('waitForCommitted still raises it', async () => {
    const { ddb } = mock({
      ddb_getCommitStatus: [{ status: 'applied', durable: true, readToken: '0x30', blockNumber: 48 }],
    });
    await ddb.waitForCommitted('0xtx');
    expect(ddb.readFloor).toBe('48');
  });

  it('falls back to blockNumber when the node reports no readToken', async () => {
    const { ddb } = mock({ ddb_getCommitStatus: [{ status: 'applied', durable: true, blockNumber: 48 }] });
    await ddb.getCommitStatus('0xtx');
    expect(ddb.readFloor).toBe('48');
  });

  it('a SKIPPED or UNKNOWN commit raises NOTHING', async () => {
    // A skipped commit never happened and an unknown one has no verdict on this node. Banking either
    // as a floor would pin the session to a block the client was never shown -- the inverse of the
    // defect this exists to prevent, and a self-inflicted -32061 on every later read.
    const { ddb } = mock({ ddb_getCommitStatus: [{ status: 'skipped', reason: 'replay', readToken: '0x99' }] });
    await ddb.getCommitStatus('0xtx');
    expect(ddb.readFloor).toBeUndefined();

    const { ddb: d2 } = mock({ ddb_getCommitStatus: [{ status: 'unknown', readToken: '0x99' }] });
    await d2.getCommitStatus('0xtx');
    expect(d2.readFloor).toBeUndefined();
  });
});

describe('DB-09: what happens when the floor cannot be reached (-32061)', () => {
  // Claim 7 -- "a read that cannot reach the floor is now REFUSED instead of answered with older
  // data" -- is the ONE behaviour change that can turn a previously-succeeding read into an error,
  // and it had no test anywhere in the 880-test suite. Every test mocked a success.

  const refusing = (floorFrom: string) => {
    const sent: { method: string; params: any[] }[] = [];
    const provider: any = {
      send: (method: string, params: any[]) => {
        sent.push({ method, params });
        if (method === 'ddb_selectVersioned') return Promise.resolve(rowsAt(floorFrom));
        const err: any = new Error('read version not reached in time');
        err.code = DDB_READ_DEADLINE_CODE;
        return Promise.reject(err);
      },
    };
    return { ddb: new Ddb(provider), sent };
  };

  it('the refusal propagates to the caller with the node code, rather than being swallowed', async () => {
    const { ddb } = refusing('0x15');
    await ddb.selectVersioned('s', 't');
    await expect(ddb.select('s', 't')).rejects.toMatchObject({ code: DDB_READ_DEADLINE_CODE });
  });

  it('a refusal does NOT lower or clear the floor', async () => {
    // The floor is a statement about what this client has already been SHOWN. A read failing to reach
    // it does not un-show those rows, so relieving the floor on failure would hand back exactly the
    // backwards read the feature prevents -- and would do it precisely when the cluster is lagging,
    // which is when it matters.
    const { ddb } = refusing('0x15');
    await ddb.selectVersioned('s', 't');
    await expect(ddb.select('s', 't')).rejects.toBeDefined();
    expect(ddb.readFloor).toBe('21');
  });

  it('the documented per-call escape works: an explicit minVersion bypasses the floor', async () => {
    const { ddb, sent } = refusing('0x15');
    await ddb.selectVersioned('s', 't');
    await expect(ddb.select('s', 't', { minVersion: 0 })).rejects.toBeDefined();
    // The point is the WIRE: an explicit 0 won over a floor of 21, so the caller really did get the
    // escape the docs promise. (This provider refuses everything, so the rejection is expected.)
    expect(sent[1].params[2]).toEqual({ minVersion: '0x0' });
  });

  it('resetReadFloor is the session-level escape', async () => {
    const { ddb, sent } = refusing('0x15');
    await ddb.selectVersioned('s', 't');
    ddb.resetReadFloor();
    expect(ddb.readFloor).toBeUndefined();
    await expect(ddb.select('s', 't')).rejects.toBeDefined();
    expect(sent[1].params[2]).toEqual({});
  });
});

describe('DB-09: setReadFloor is an explicit setter and refuses what it cannot read', () => {
  // The tolerant parse is right on a read RESULT -- a malformed field must not fail a successful
  // read. It is wrong on a public setter whose documented job is carrying a floor across a
  // serialization boundary (a worker message, localStorage, a page reload), which is exactly where a
  // malformed value arrives. Swallowing it leaves the caller reading with NO floor while believing
  // the session is pinned: the backwards read this exists to prevent, with nothing to notice.

  it.each([['' ], ['not-a-number'], ['21abc'], ['-5'], ['0x'], [21.5], [true as any], [{} as any]])(
    'throws on %p', (bad: any) => {
      const { ddb } = mock({});
      expect(() => ddb.setReadFloor(bad)).toThrow(/not a block number/);
      expect(ddb.readFloor).toBeUndefined();
    },
  );

  it('accepts decimal, hex, number and bigint', () => {
    const { ddb } = mock({});
    ddb.setReadFloor('21'); expect(ddb.readFloor).toBe('21');
    ddb.setReadFloor('0x20'); expect(ddb.readFloor).toBe('32');
    ddb.setReadFloor(40); expect(ddb.readFloor).toBe('40');
    ddb.setReadFloor(BigInt(50)); expect(ddb.readFloor).toBe('50');
  });

  it('a LOWER value is ignored without throwing -- that is the monotonic rule, not a parse failure', () => {
    const { ddb } = mock({});
    ddb.setReadFloor('100');
    expect(() => ddb.setReadFloor('5')).not.toThrow();
    expect(ddb.readFloor).toBe('100');
  });

  it('the documented cross-instance hand-off typechecks and works, including the no-floor case', async () => {
    // `b.setReadFloor(a.readFloor)` is the pattern the docstring prescribes. readFloor returns
    // `string | undefined`, so the setter has to accept undefined or the prescribed line is a compile
    // error -- which it was.
    const { ddb: a } = mock({ ddb_selectVersioned: [rowsAt('0x15')] });
    const { ddb: fresh } = mock({});
    expect(() => fresh.setReadFloor(fresh.readFloor)).not.toThrow(); // undefined -> no-op
    await a.selectVersioned('s', 't');
    const { ddb: b, sent } = mock({ ddb_select: [[]] });
    b.setReadFloor(a.readFloor);
    expect(b.readFloor).toBe('21');
    await b.select('s', 't');
    expect(sent[0].params[2]).toEqual({ minVersion: '0x15' });
  });
});

describe('DB-09: monotonicReads:false governs APPLYING the floor, not tracking it', () => {
  it('the floor is still tracked, so a caller who opted out can still hand it on', async () => {
    const { ddb, sent } = mock(
      { ddb_selectVersioned: [rowsAt('0x15')], ddb_select: [[]] },
      { monotonicReads: false },
    );
    await ddb.selectVersioned('s', 't');
    expect(ddb.readFloor).toBe('21');          // tracked
    await ddb.select('s', 't');
    expect(sent[1].params[2]).toEqual({});     // but not applied
  });
});
