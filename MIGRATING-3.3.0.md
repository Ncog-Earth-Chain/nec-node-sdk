# Migrating to `@ncog/necjs` 3.3.0

**3.3.0 is a MINOR bump that changes behaviour four callers can observe.** Nothing here changes a
signature, so TypeScript will not flag any of it — that is precisely why it is written down. Each
change replaces a value that was invented on a failed read with a refusal naming what failed.

If your code wraps these calls in `try/catch` and reports the error, you need no changes. If it
relies on the old return value, read the matching section.

---

## 1. `getAllTransactions` / `getAllTokens` throw on a GraphQL error

**Before:** when the query failed, both returned the raw response envelope —
`{ data: { account: null }, errors: [...] }`.

**Now:** both throw, naming the server's own error messages.

**Why this had to change.** GraphQL reports errors with **HTTP 200**, so `axios` resolves and the
`catch` block never ran. The envelope carries no `txList` and no `tokenSummaries`, so the near-universal
consumer idiom —

```js
const edges = account?.txList?.edges || [];     // [] for a server-side failure
const tokens = result?.tokenSummaries ?? [];    // same
```

— read a broken request as an account with no history. This is not a hypothetical: the comment above
`getAllTransactions`' query records the incident, in which one field the deployed schema had dropped
failed the entire document and "took transaction history down with it in both wallets … the UI
reported an account with no transactions rather than a broken request."

`account(address: Address!): Account!` is **non-nullable** in the deployed schema, so a null account is
always a resolver error — an address the chain has never seen returns a real `Account` with zeroed
fields. There was no legitimate caller of the old shape.

**What to do:**

```js
let account = null;
try {
  account = await getAllTransactions({ url, variables });
} catch (err) {
  // Show "history unavailable", not "no transactions".
  showHistoryUnavailable(err.message);
}
```

A real but empty history still returns normally: `{ txList: { edges: [], pageInfo: { hasNext: false } } }`.

---

## 2. `contract.call()` throws when the node returns no data

**Before:** an `eth_call` answering `0x`, `0x0` or `''` for a function whose ABI declares outputs
returned `[]`.

**Now:** it throws, naming the contract address, the method and the value received.

**Why.** `[]` is a value. For a function declared to return a `uint256` or an `address` the caller got
an array where a number belongs — `result[0]` is `undefined` — and no failure was ever reported. In
practice the cause is one of: no contract at that address on this network, a revert with no reason, or
an undecodable answer. All three are failures to read.

**A genuine zero is unaffected**, and that is pinned by a test. The node returns a full 32-byte word
for a `uint256`; `normalizeResponse` passes anything with 40+ hex digits through unchanged, so a real
zero arrives as the padded word and decodes to `0` without touching this path. A function declaring
**no** outputs may still return nothing — the check requires `outputs.length > 0`.

---

## 3. `ContractFactory.deploy()` no longer invents a gas limit

**Before:** when `eth_estimateGas` failed, the limit was set to `7000000` and the deployment was
broadcast anyway.

**Now:** `deploy()` throws, repeating the node's reason.

**Why.** `estimateGas` failing is not a gap a default can fill. It is the node having **executed** your
constructor against current state and reported that it reverts. Substituting a limit turned that
refusal into a signed, broadcast, paid-for transaction, which then reverted on chain and consumed the
gas — because the deployer had overridden the one check that would have stopped it. The caller lost
money and was told nothing.

**What to do:** fix the constructor arguments or the deployer balance. If you genuinely want to deploy
without an estimate, pass an explicit `options.gasLimit` — that path is untouched, and `estimateGas`
is not even consulted:

```js
await factory.deploy(args, { from, gasLimit: 7000000 }); // deliberate, and still supported
```

---

## 4. `EventStream` polling reports a failed height read instead of replaying from genesis

**Before:** if reading the current block height failed as polling started, `lastBlockNumber` was set to
`0` and polling began.

**Now:** the stream emits `'error'` and does not start. Retry once the node is reachable.

**Why.** Zero was not a fallback, it was a **watermark**. The next tick computes
`fromBlock = lastBlockNumber + 1` and requests logs from block 1 to head, so the contract's entire
event history is re-emitted as live `'data'` events. A subscriber that credits a deposit, advances a
nonce or sends a notification per event does all of it again, for every event since deployment —
caused by a single failed height read at startup.

**What to do:** you already need an `'error'` handler (the websocket-failure path uses the same
channel). Treat this one as "not started" and retry:

```js
stream.on('error', (err) => {
  if (/event polling was not started/.test(err.message)) scheduleRetry();
});
```

A real height of `0` — a genuinely empty chain — is still accepted.

---

## Verifying

```
npx jest tests/absence-is-not-a-reading.test.ts tests/contract.test.ts tests/graphql.test.ts
```

The four behaviours above were each measured by restoring the old code and confirming the suite goes
red: the GraphQL envelope fails 4, the `7000000` fallback fails 3, `return []` fails 4, and the
block-0 watermark fails 2.
