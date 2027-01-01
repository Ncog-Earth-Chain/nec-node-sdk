# 3.3.1

Two defects that only showed against a real node. No signature changed.

1. **The DDB resolver could not resolve.** On 3.3.0, every call that resolves the sealed host group threw
   `the node did not report the latest block epoch`: `Ddb.resolve`, `requestCapabilityToken`,
   `issuePrivateReadCapability`, `DdbResolver.resolve`, and `issueCapabilityToken` unless you passed
   `groupVersion`.
2. **`Provider` rewrote bytes as decimal numbers.** Public keys, signatures, calldata, event data, filter ids and
   your own table rows could come back changed. If you worked around that, read
   [Bytes stay bytes](#bytes-stay-bytes) before you upgrade.

## Fixed

- **`DdbResolver.currentEpoch()` reads `eth_currentEpoch`.** It read an `epoch` field from the latest block, and
  no NCOG block has one. The node reports the epoch through its own method, and that epoch is the one
  `ddb_resolveDatabase` answers for, so the per-epoch cache works as documented.
- **A missing or malformed epoch is an error, never epoch 0.** `null`, an empty string, `0x`, a fraction or a
  value above 2^53 throws `the node did not report the current epoch: eth_currentEpoch answered ...`. In
  JavaScript `Number(null)` is `0`, so a plain conversion would have invented one.

- **`Provider` returns bytes as the node served them.** See the next section.
- **`Ddb.resolveHostGroup` works through a `Provider`.** It always threw `the served record is not hex`, and its
  check of `storageBytes` read the decimal text a `Provider` returns as hex.

## Bytes stay bytes

`Provider` turns a hex quantity into a decimal string, or into a number when it is the whole result. It did the
same to any bytes that were not exactly 20 or 32 long (40 or more hex digits when they were the whole result).

| What you read | 3.3.0 | 3.3.1 |
| --- | --- | --- |
| `getDdbCommittee()` public keys | decimal text, so a valid group-durability receipt failed against them | `0x` hex |
| `resolveHostGroup()` | always threw | the verified record |
| `providerClaim()` `claim`, `quotePlacement()` `calldata`, `getStateAcc()` `acc` | decimal text | `0x` hex |
| Transaction `input`, `pubKey`, `signature`; `signTransaction()` `raw` | decimal text; a plain transfer's `input` was `'0'` | `0x` hex; `'0x'` |
| Log `data`, `logsBloom`, block `extraData` | decimal text unless 32 bytes long | `0x` hex |
| `contract.events` (HTTP polling fallback) | dropped every event whose data is not exactly one word | delivers them |
| `newFilter()` and the other filter ids | a rounded number the node did not recognise, so `watchLogs` failed | the id |
| `getCode()`, `call()` with a result under 20 bytes | a number | `0x` hex |
| Rows from `select`, `query`, `selectVersioned` and the signed, token and procedure reads | a `bytea` cell, or text such as `'0x10'`, became decimal text; `'0xnot hex'` threw | the cell as stored |
| `getSchema()` | the same, inside the definition | the definition as deployed |

Quantities are unchanged: `blockNumber`, `value`, `gas`, `gasPrice`, `nonce`, `status`, `timestamp`, `weight`,
`readToken`, `servedVersion` and the rest keep the type and spelling they had in 3.3.0.

**If your code undid the conversion,** for example `BigInt(tx.input).toString(16)`, or compared a plain transfer's
`input` with `'0'`, remove that. Turning the decimal text back was never safe: leading zero bytes were lost.

Details, if you need them:

- Byte fields are recognised by name, because `0x01` as calldata and `0x01` as a number look the same. A field with
  more than 64 hex digits is always kept, whatever its name. A **new, short** byte field that a later node adds
  under a name this SDK does not know would still be read as a quantity.
- `normalizeResponse` takes an optional `method`. Pass it when you decode a raw response by hand, so that rows and
  byte results are recognised: `normalizeResponse(result, { method: 'ddb_select' })`.
- A block's `nonce` is eight zero bytes on NCOG. It stays `'0'`, as before.

## Why the tests were green

The byte conversion was hidden by stand-ins that replaced `Provider`. `tests/provider-bytes.test.ts` now puts a real
`Provider` in front of a local HTTP server: 26 of its 29 tests fail on the 3.3.0 conversion, and the 3 that pass are
the ones that pin the quantities.

The stand-in nodes in the test suite answered `eth_getBlockByNumber` with an invented `epoch`. They now answer
the way a node does: a block without that field, and `eth_currentEpoch`. With the stand-ins corrected, the 3.3.0
resolver fails 72 of the 141 tests in the five files that use it.

## If you worked around it

A wrapper that adds `epoch` to the latest block can stay or go. 3.3.1 does not read the latest block, so the
wrapper has no effect. A mocked node in your own tests needs to answer `eth_currentEpoch` with a hex string.

## Verifying

```
npx jest tests/ddb-resolve.test.ts tests/ddb-aliases.test.ts tests/ddb-capability.test.ts \
  tests/ddb-capability-wallet.test.ts tests/ddb-placement-proof.test.ts
npx jest tests/provider-bytes.test.ts
curl -s -X POST https://chain-api-test.ncog.com/rpc -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_currentEpoch","params":[]}'
```
