# Quickstart — your first transaction and your first database read

Fifteen minutes, no wallet install, no local node. You will create a post-quantum account, get testnet
funds, send a transaction, run a **relational JOIN** against the chain's decentralized database, and
**write a row into it** that you then read back.

Nothing here is illustrative. Sections 1-7 came from one clean run against the live testnet on
**2026-11-26** with `@ncog/necjs@3.0.1` installed from npm. Section 8 was added after a second clean
run on **2026-12-23** with `@ncog/necjs@3.1.0`, from a fresh account that had never existed before, and
its block numbers are from that run. Its contract definition is printed exactly as it was submitted —
the transcript was re-taken after the definition changed, rather than carried over.

> **This is a disposable testnet.** Chain id **2570**. It can be reset without notice, and its NEC has no
> value. Do not put anything you care about on it.

---

## 1. Install

```bash
mkdir ncog-quickstart && cd ncog-quickstart
npm init -y
npm install @ncog/necjs
```

Node 18 or newer (the examples use the built-in `fetch`).

Set the endpoint once:

```bash
export NCOG_RPC=https://chain-api-test.ncog.com/rpc
```

Ask whoever runs the testnet for the host. The examples below assume `NCOG_RPC` is set.

---

## 2. Create a post-quantum account

NCOG signs with **ML-DSA-87** (FIPS 204), not secp256k1. That is the whole point of the chain, and it is
the first thing you will notice: **there is no `Wallet.createRandom()`.** Generate the key pair, then
build a wallet from it.

```js
const { Wallet, generateMLDSAKeyPair } = require('@ncog/necjs');

const kp = await generateMLDSAKeyPair();
const w  = await Wallet.create(kp.privateKey);

console.log(w.address);
console.log(w.privateKey.replace(/^0x/, '').length, 'hex chars');
```

```
0xed3b9e45f1572bc8386f0f8f366778f44747dbbc
9792 hex chars
```

**9,792 hex characters**, against 64 for an Ethereum key. Plan for that: it is why signatures cost what
they cost later in this guide, and why you should never paste one into a form field expecting 32 bytes.

---

## 3. Check you are on the chain you think you are

```js
const { Provider } = require('@ncog/necjs');
const provider = new Provider(process.env.NCOG_RPC);

console.log(await provider.rpc('eth_chainId', []));
```

```
2570
```

Note it returns `2570`, not `"0x0a0a"` — `provider.rpc` decodes hex quantities for you. That convenience
has two sharp edges, and you need both before you write anything that moves money. See
**[Two things to know about `provider.rpc`](#two-things-to-know-about-providerrpc)** below; the short
version is that for a **balance** or any other exact quantity you should call the node directly:

```js
async function rawRpc(method, params = []) {
  const r = await fetch(process.env.NCOG_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

console.log(await rawRpc('web3_clientVersion'));
```

```
ncogearthchain/v1.0.2-rc.5-96ac5d71-2026-11-25/linux-amd64/go1.26.8
```

Keep `rawRpc` around. You will use it for every exact number in this guide.

---

## 4. Get testnet funds

```js
const res = await fetch('https://chain-api-test.ncog.com/faucet', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ address: w.address }),
});
console.log(res.status, await res.json());
```

```
200 {"ok":true,"txHash":"0x0cb2ad12...f68941","amountNec":"5"}
```

Then wait for it, reading the **raw hex** so the number is exact:

```js
let balHex = '0x0';
for (let i = 0; i < 24; i++) {
  balHex = await rawRpc('eth_getBalance', [w.address, 'latest']);
  if (BigInt(balHex) > 0n) break;
  await new Promise(r => setTimeout(r, 5000));
}
console.log(balHex, '=', BigInt(balHex) / 10n ** 18n, 'NEC');
```

```
arrived after 5s
0x4563918244f40000 = 5 NEC
```

**If you get a 429**, that is the faucet's own limiter, not an error in your code. It gives **5 NEC**,
**once per address per day**, with a per-source-IP hourly limit and a global daily cap. The response
body says which one you hit:

```
429 {"error":"this address already claimed; try again in about 19h"}
429 {"error":"too many claims from this address range this hour"}
429 {"error":"the faucet has reached its daily cap; try tomorrow"}
```

5 NEC is enough for many transactions and many DDB writes — a write costs a fraction of a NEC — so one
claim should carry you through this guide and well past it.

---

## 5. Send a transaction — and estimate the gas

**Do not hardcode 21000.** A post-quantum signature is charged per byte, so a plain transfer on NCOG costs
roughly **six times** an Ethereum transfer:

```js
const to    = '0x' + '11'.repeat(20);
const value = '0x' + (10n ** 16n).toString(16);          // 0.01 NEC

const estHex = await rawRpc('eth_estimateGas', [{ from: w.address, to, value }]);
console.log(estHex, '=', BigInt(estHex), 'gas');
```

```
0x21128 = 135464 gas
```

Now sign and send. `w.connect(provider)` gives you a signer:

```js
const signer = w.connect(provider);

const hash = await signer.sendTransaction({
  from:     w.address,
  nonce:    await rawRpc('eth_getTransactionCount', [w.address, 'pending']),
  gasPrice: await rawRpc('eth_gasPrice', []),
  gasLimit: '0x' + ((BigInt(estHex) * 12n) / 10n).toString(16),   // estimate + 20%
  to, value,
});
console.log(hash);
```

```
0xbcfcc738c95ef55b53ac6c429551cf8c43187a87b386c8a46d79c22ddb45fedb
```

And the receipt:

```js
let rcpt = null;
for (let i = 0; i < 24 && !rcpt; i++) {
  rcpt = await rawRpc('eth_getTransactionReceipt', [hash]);
  if (!rcpt) await new Promise(r => setTimeout(r, 5000));
}
console.log(rcpt.blockNumber, rcpt.gasUsed, rcpt.status);
```

```
0xc1d  0x21bbd  0x1
```

**Look at those two numbers together.** The estimate was **135,464**; the transaction actually used
**138,173**. The estimate came in **2,709 gas low**, which is why the `* 12 / 10` buffer above is not
decoration — send it at exactly the estimate and you risk `out of gas`. Always pad.

---

## 6. Read the decentralized database

This is the part no other chain does. NCOG stores **relational tables** with real SQL semantics, and a
read needs no key, no gas and no signature.

```js
const { Ddb } = require('@ncog/necjs');
const ddb = new Ddb(provider);

const rows = await ddb.select('c_dec0de0000000000000000000000000000002570', 'customers', { limit: 3 });
rows.forEach(r => console.log(r));
```

```
{ id: 1, name: 'Northwind Logistics', region: 'EMEA' }
{ id: 2, name: 'Pacific Freight',     region: 'APAC' }
{ id: 3, name: 'Atlas Components',    region: 'EMEA' }
```

Now the thing worth the install — a **stored procedure doing a JOIN and an aggregate**, executed by the
chain:

```js
const byRegion = await ddb.callReadProcedure(
  'c_dec0de0000000000000000000000000000002570', 'revenue_by_region', ['0']);

byRegion.forEach(r => console.log(r.region_name, r.order_count, r.revenue));
```

```
AMER  101  1382154.00
APAC  203  2747650.75
EMEA  203  2698600.75
```

That is a `JOIN` between `orders` and `customers` with a `SUM` and a `GROUP BY`, run on chain. The
contract has exactly two tables — `region` is a **column** of `customers`, not a table — and the whole
procedure body is one statement the validators execute:

```sql
SELECT c.region, count(*)::bigint, sum(o.amount)
  FROM orders o JOIN customers c ON c.id = o.customer_id
 WHERE o.amount >= $p_min_amount
 GROUP BY c.region ORDER BY 1
```
The revenue figures are **exact decimals**, not floats — the database keeps `NUMERIC` precision, so money
adds up to the cent.

---

## 7. Write to the decentralized database

A read needs nothing. A **write** needs three things, and the third is the one people miss.

```js
const { Ddb, generateMLDSAKeyPair, mldsaPublicKeyToAddress } = require('@ncog/necjs');
const ddb = new Ddb(provider);

const definition = {
  contract_name: 'mydb',
  contract_address: myAddress,
  author: myAddress,                 // REQUIRED — a contract must declare its deploying account
  version: '1.0.0',
  schema: { tables: [{ name: 'kv', columns: [
    { name: 'k', type: 'text', constraints: ['primary key', 'not null'] },
    { name: 'v', type: 'text', constraints: ['not null'] },
  ] }] },
  procedures: [],
  roles: [],                          // a string[], NOT an object. There is no `permissions` field.
};

const { requestId, commitTxHash } =
  await ddb.submitOperationSigned(myPrivateKey, 'createschema', 'mydb', definition);
```

**You sign; the endpoint never holds your key.** The public node is a key-less ingress: it relays your
signed operation to a committee member and returns that member's answer verbatim. Your ML-DSA-87
signature covers the operation end to end.

### Then check that it landed. This step is not optional.

`submitOperationSigned` returns a `requestId` **and** a `commitTxHash` **whether or not the operation
applies**. Stop there and you cannot tell the two apart — a write by an under-funded account comes back
looking exactly like a success, while nothing was written and no error was raised anywhere.

```js
let st;
for (let i = 0; i < 40; i++) {                   // ~60 s; a commit normally lands in about 1 s
  st = await provider.send('ddb_getCommitStatus', [commitTxHash]);
  if (st.status === 'applied' || st.status === 'skipped') break;
  await new Promise(r => setTimeout(r, 1500));   // 'unknown' = no verdict YET, so keep asking
}
if (st.status !== 'applied') throw new Error(`write did not land: ${st.status} ${st.reason || ''}`);
```

```
{ status: 'applied', durable: true, durableBlockNumber: '62921',
  readToken: '62921', blockNumber: '62921' }
```

**The success value is `applied`. There is no `committed`.** The status is one of exactly three:

| status | meaning |
|---|---|
| `applied` | included at block validity — the write is authoritative on chain. This is success. |
| `skipped` | excluded on **every** node; the write did **not** happen. `reason` tells you what to do: `unpayable_gas`, `state_chain_break`, `signed_prior_mismatch`, `row_lock_lost` → resubmit. `already_applied`, `replay` → the effect landed elsewhere. `constraint_violation`, `no_apply_sql` → attributable; do **not** resubmit unchanged. |
| `unknown` | this node has **no verdict** — not finalized yet, outside the retention window, or the node restarted. Neither outcome; poll again. |

`ddb_getCommitStatus` takes the **commit tx hash**, not the `requestId`. This is also why
`submitOperationSigned` is the method to use rather than the five older convenience wrappers — those
discard the commit hash, which puts this check out of reach. `durable: true` is stronger than `applied`
alone: the write is past the group-durable point, not merely in a valid block. `readToken` is the
version token for a read-your-write follow-up.

**Do not reach for `waitForEndorsement` here — against the public endpoint it cannot work.** It and
`getEndorsementStatus` track the *endorsement round*, which lives on a committee member; the public
node relays your signed operation and holds no endorsement state of its own. Measured on
`https://chain-api-test.ncog.earth` (the same box, now `chain-api-test.ncog.com`), a
`createSchemaSigned` whose deploy **succeeded** answered

```
RPC Error: endorsement request not found (code: -32000)
```

so the failure is reported by the tracking call, about a write that landed. Poll
`ddb_getCommitStatus` on the commit hash instead — and if you are on one of the convenience wrappers
that returns only a `requestId`, that is the second reason to move to `submitOperationSigned`.

### What a write costs, and what to watch for

- **You** pay the DDB charge for the operation; the committee member pays the commit transaction's own
  gas. If you cannot cover the charge, the operation is skipped **deterministically on every node** —
  `reason: 'unpayable_gas'`. 5 NEC from the faucet is ample.
- Leave `preimageVersion` alone. The default `'auto'` asks the node and signs **v1** on this testnet,
  which is what it validates. Forcing `2` gets every operation refused with
  `caller signature verification failed`, which reads like a key problem and is a version mismatch.
- `validateContractDefinition` will **not** catch a missing `author` or `roles` given as an object: it
  returned `{"eligible":true,"errors":[]}` for a definition missing both, and the node refused them one
  round trip later.

Verified against `https://chain-api-test.ncog.earth` (the same box, now
`chain-api-test.ncog.com`) with this exact published package: a freshly
generated address, funded by the faucet, deployed a contract and had it come back `applied` and
`durable` in about a second.

---

## 8. Put a row in it — and the identifier changes under you

The contract you just deployed has an empty table and **no way to fill it**, which is the trap this
section exists to remove. There is no `insert` operation. The signable mutations are exactly
`createschema`, `updateschema`, `deleteschema`, `callprocedure`, `grantrole`, `revokerole` — so **rows
are written only by calling a procedure the contract declares**, and declaring one is a deploy-time
decision. Section 7 told you to write `procedures: []`, so `mydb` cannot be written to as it stands.

It is not lost. Schema change is additive and `updateschema` explicitly supports adding a procedure
(`add-procedure` is one of its migration kinds), so `updateSchemaSigned` can fix `mydb` in place
without redeploying — the contract address and its registry entry stay as they are.

What follows deploys a **second, separate contract** instead, so that every line below is a transcript
of one real run rather than two paths spliced together. It is called `strangernotes` and it has one
table, `notes`, and one procedure. `mydb` and `kv` from section 7 play no part in it.

```js
const definition = {
  contract_name: 'strangernotes',
  contract_address: myAddress,
  author: myAddress,
  version: '1.0.0',
  schema: { tables: [{ name: 'notes', columns: [
    { name: 'id',   type: 'int',  constraints: ['primary key', 'not null'] },
    { name: 'body', type: 'text', constraints: ['not null'] },
  ] }] },
  // $p_id and $p_body bind the parameters. No `access` key: see the note below.
  procedures: [{
    name: 'add_note',
    params: [{ name: 'p_id', type: 'int' }, { name: 'p_body', type: 'text' }],
    body: 'INSERT INTO notes (id, body) VALUES ($p_id, $p_body)',
  }],
  roles: [],
};
```

> **Do not put `access` in a procedure you are submitting.** `ddb_getSchema` *returns* an `access` array
> on every procedure, so it looks like part of the shape — but it is built on READ from the
> `procedure_access` join table and there is no `access` field on input. The node parses a definition
> with a plain `json.Unmarshal`, so the key is discarded with no error, and an empty `access: []` you
> meant as "restrict this" declares nothing at all. On input, access control is `role_required` on the
> procedure, or `procedure_access: [{ procedure, allowed_roles }]` on the contract.

Deploy it exactly as in section 7 — `submitOperationSigned(myPrivateKey, 'createschema',
'strangernotes', definition)` — then check its commit status the same way.

Now call the procedure. **The third argument is no longer the contract name.**

```js
const db = Ddb.deriveDbName(myAddress);        // c_<40 hex>

const call = await ddb.submitOperationSigned(
  myPrivateKey, 'callprocedure', db,          // <-- db name, NOT 'strangernotes'
  { procedure: 'add_note', args: ['1', 'hello from a stranger'] });
```

Pass the contract name here — `'strangernotes'`, the same string `createschema` accepted one call
earlier — and you get:

```
operation refused before preview: contract not found for schema strangernotes
```

which says *contract not found* about a contract that exists and is `applied`. The identifier is what
is wrong, not the contract. There are **three** forms and each call wants a particular one:

| Call | Identifier | Example |
|---|---|---|
| `createschema` | the contract **name** | `strangernotes` |
| `callprocedure`, `updateschema`, `grantrole`, `revokerole` | the **db name** | `c_5b78…463c` |
| `select`, `query`, `callReadProcedure` | the **db name** | `c_5b78…463c` |
| `getSchema` | the contract **address** | `0x5b78…463c` |

`docs/DDB_FUNCTION_REFERENCE.md` lists the same rule per method, including the three above that this
run did not exercise. `Ddb.deriveDbName(address)` produces the db name, and it is `c_` + the address
lowercased with `0x` removed — nothing more.

Check it landed exactly as before, then read your own write back with the version token so you cannot
be served a view from before it:

```js
let st2;
for (let i = 0; i < 40; i++) {
  st2 = await provider.send('ddb_getCommitStatus', [call.commitTxHash]);
  if (st2.status === 'applied' || st2.status === 'skipped') break;
  await new Promise(r => setTimeout(r, 1500));
}
console.log(await ddb.select(db, 'notes', { limit: 5, minVersion: st2.readToken }));
```

```
[ { body: 'hello from a stranger', id: 1 } ]
```

### The whole path, measured

A brand-new account, this published package, nothing pre-arranged:

```
[+0.1s]  new account 0x57b7676394df7f14bb4f13d0fb2a6369cee3f229
[+1.7s]  faucet ok=true amountNec=5
[+8.2s]  balance 5 NEC
[+13.0s] createschema    -> applied durable=true block 75338
[+14.2s] contract-name identifier -> refused: contract not found for schema strangernotes
[+18.2s] callprocedure   -> applied durable=true block 75339
[+18.7s] read-your-write -> [ { body: 'hello from a stranger', id: 1 } ]
```

Including the wrong-identifier refusal, so the error quoted above is this run's, not a remembered one.

Account to a durable row in the chain's database in under twenty seconds, with no node of your own, no
wallet install, and no key ever leaving your machine.

---

## Two things to know about `provider.rpc`

Both are real defects in the published **3.0.1**, both have simple workarounds, and both are worth
knowing before you ship anything.

**It throws on any method whose result is text.** `web3_clientVersion` and `net_version` both return a
string, and `provider.rpc` tries to parse every string result as a hex quantity. Use `rawRpc` for those.
*Fixed in source; reaches you in the next release.*

**It rounds every quantity above 2⁵³.** `provider.rpc` decodes hex into a JavaScript `number`, and
1 NEC is 10¹⁸ wei — so essentially every real balance is affected:

| value | exact | what `provider.rpc` returns |
|---|---|---|
| 1 NEC | `1000000000000000000` | correct, by luck |
| 1 NEC + 1 wei | `1000000000000000001` | `1000000000000000000` — the wei is gone |
| 80,000,000 NEC | `80000000000000000000000000` | `8e+25` — not a value any RPC accepts back |

It cannot create money: the node is authoritative and refuses an overspend. But a wallet deciding "can
the user afford this" from `provider.rpc` is deciding with a rounded number, and anything that writes the
result into a transaction value writes `8e+25`.

**So: read the raw hex and use `BigInt` for anything you compare, display as a balance, or send.** That is
what `rawRpc` is for throughout this guide, and what the faucet and the testnet deploy scripts do.

---

## What you just proved

- A post-quantum account, created client-side, with an ML-DSA-87 key.
- A signed transaction accepted by a live chain, with its real gas cost measured rather than assumed.
- A relational JOIN with exact decimal arithmetic, read from chain state without a key.
- A **client-signed write** to that database through a public endpoint that holds no key of yours —
  confirmed landed by its commit status, not merely accepted.
- A **row** written by a procedure the contract declares, read back under its own version token, under
  twenty seconds after the account first existed.

## Where to go next

- **[docs/API_REFERENCE.md](docs/API_REFERENCE.md)** — the full client surface.
- **[docs/DDB_FUNCTION_REFERENCE.md](docs/DDB_FUNCTION_REFERENCE.md)** — writing to the database:
  schemas, data contracts, procedures and permissions.
- **[docs/CONTRACT_FUNCTION_REFERENCE.md](docs/CONTRACT_FUNCTION_REFERENCE.md)** — EVM contracts, which
  work as you expect, with post-quantum signatures underneath.

**One limit to plan around before you design a write path:** a single DDB commit transaction currently
carries at most **4 operations**. That ceiling is derived, not chosen — the 128 KiB transaction limit
divided by what a committee quorum's ML-DSA-87 signatures cost — so batch accordingly.
