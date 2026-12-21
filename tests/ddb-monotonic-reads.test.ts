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
import { Ddb } from '../src/ddb';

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

  it('a node that answers without servedVersion leaves the floor alone instead of throwing', async () => {
    // An older node, or a shape the Provider normalized differently. A successful read must not
    // become a thrown error: no floor is no worse than the behaviour that preceded this change.
    const { ddb } = mock({ ddb_selectVersioned: [{ rows: [], dataVersion: '0x5' }] });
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
