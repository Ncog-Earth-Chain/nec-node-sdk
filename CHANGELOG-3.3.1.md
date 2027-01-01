# 3.3.1

**No DDB capability could be minted through the resolver against a real node before this release.** If you are
on 3.3.0 and call `Ddb.resolve`, `issueCapabilityToken`, `requestCapabilityToken`, `issuePrivateReadCapability`
or `DdbResolver` directly, every call threw `the node did not report the latest block epoch`. Upgrading is the
only change you need: no signature changed.

## Fixed

- **`DdbResolver.currentEpoch()` reads `eth_currentEpoch`.** It read an `epoch` field from the latest block, and
  no NCOG block has one. The node reports the epoch through its own method, and that epoch is the one
  `ddb_resolveDatabase` answers for, so the per-epoch cache works as documented.
- **A missing or malformed epoch is an error, never epoch 0.** `null`, an empty string, `0x`, a fraction or a
  value above 2^53 throws `the node did not report the current epoch: eth_currentEpoch answered ...`. In
  JavaScript `Number(null)` is `0`, so a plain conversion would have invented one.

## Why the tests were green

The stand-in nodes in the test suite answered `eth_getBlockByNumber` with an invented `epoch`. They now answer
the way a node does: a block without that field, and `eth_currentEpoch`. With the stand-ins corrected, the 3.3.0
resolver fails 72 of the 141 tests in the five files that use it.

## If you worked around it

A wrapper that adds `epoch` to the latest block can stay or go. 3.3.1 does not read the latest block, so the
wrapper has no effect. A mocked node in your own tests needs to answer `eth_currentEpoch` with a hex string.

## Verifying

```
npx jest tests/ddb-resolve.test.ts tests/ddb-aliases.test.ts tests/ddb-capability.test.ts tests/ddb-capability-wallet.test.ts
curl -s -X POST https://chain-api-test.ncog.com/rpc -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_currentEpoch","params":[]}'
```
