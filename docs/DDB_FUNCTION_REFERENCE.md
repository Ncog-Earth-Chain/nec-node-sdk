# DDB Function Reference

This document is the complete reference for the **DDB (Decentralized DataBase)** module of the
`necjs` SDK — the client for NCOG Earth Chain's on-chain relational database (`ddb_*` JSON-RPC
namespace). It covers the write/read model, the full `Ddb` class surface, the typed
`ContractDefinition` authoring surface, and the point-op (row-lock) rules — with a fully worked
row-lock-eligible example.

Every symbol below is exported from `necjs`. Import them from the package root:

```typescript
import {
  Provider,
  Ddb,
  validateContractDefinition,
  isRowLockEligible,
  type ContractDefinition,
  type DdbProcedureDef,
  type DdbEndorsementStatus,
  type DdbRow,
} from '@ncog/necjs';
```

---

## 1. Model overview

### 1.1 Writes are client-signed (the production path)

A DDB **mutation** (create a schema, call a stored procedure, grant/revoke a role) is authorized by
the *caller*, who signs the operation client-side with their own **ML-DSA-87** private key. A
production node never signs on a caller's behalf.

Use the `*Signed` methods:

| Method | Purpose |
| --- | --- |
| `createSchemaSigned(signer, contractName, definition, opts?)` | Deploy a contract schema |
| `callProcedureSigned(signer, dbName, procedure, args?, opts?)` | Invoke a stored procedure |
| `grantRoleSigned(signer, dbName, role, account, opts?)` | Grant a role (admin-gated) |
| `revokeRoleSigned(signer, dbName, role, account, opts?)` | Revoke a role (admin-gated) |

Each returns a **`requestId`** — a `0x`-prefixed 32-byte hex string equal to
`keccak256(canonicalBytes ‖ requester)`. This is the endorsement request id, **not** a committed EVM
tx hash: DDB commit transactions are authored by the block leader, so a caller cannot know one
up-front. The `requestId` is the stable handle used to track the write.

The `from` address is **derived from the private key** (`address = keccak256(rawPubkey)[-20:]`), so
a signed operation always names its true signer — you never pass `from` yourself.

### 1.2 Write lifecycle

```
sign(op)  ──►  ddb_submitSignedOp  ──►  2f+1 endorsement quorum  ──►  block finality
                                                                          │
                                        async durable Postgres apply  ◄───┘
```

1. The SDK signs the operation's canonical hash with the caller's ML-DSA-87 key.
2. It submits the signed op via `ddb_submitSignedOp` and returns the `requestId`.
3. Validators endorse until a `2f+1` quorum is reached.
4. The write is committed in a finalized block.
5. The effect is applied to each node's Postgres shortly **after** commit and becomes queryable via
   the read methods.

Track the write with `getEndorsementStatus(requestId)` (single poll) or
`await waitForEndorsement(requestId)` (polls until endorsed/committed or times out).

### 1.3 Deprecated server-signed writes

The bare methods `createSchema` / `callProcedure` / `grantRole` / `revokeRole` are **DEPRECATED**.
They pass a bare `from` and rely on the node holding the caller's key, which requires the node to
run with `NEC_DDB_ALLOW_LOCAL_SIGN=1`. They **fail closed on a default (production) node** and emit a
one-time deprecation warning. Prefer the `*Signed` methods in all new code.

### 1.4 Reads need no consensus

`getSchema` / `select` / `query` hit the node's **own local Postgres** directly. They require no
consensus and return in ~milliseconds. They read what *this* node has durably applied.

### 1.5 Schema naming — contract name vs. derived db_name

This is the single most common source of confusion:

- **`createSchemaSigned` takes the raw CONTRACT NAME** (e.g. `'balances'`). The node derives the
  underlying `db_name` from the definition's `contract_name` + `contract_address`.
- **Every other schema-scoped method takes the DERIVED `db_name`** — compute it with
  `Ddb.deriveDbName(contractAddress)`.

```typescript
Ddb.deriveDbName('0x0000000000000000000000000000000000abcdef');
// 'c_0000000000000000000000000000000000abcdef'
```

Methods that take the derived `db_name`: `callProcedureSigned`, `updateSchemaSigned`,
`grantRoleSigned`, `revokeRoleSigned`, `select`, `query`, `getStateAcc`.

Methods that take something else: `createSchemaSigned` takes the raw **contract name** (the node
derives `db_name` itself from `contract_address` in the definition), and `getSchema` takes the
**contract address**.

---

## 2. `Ddb` class

```typescript
const provider = new Provider('https://chain-api-test.ncog.com/rpc');
const ddb = new Ddb(provider);
```

### Constructor

`new Ddb(provider: Provider, options?: DdbOptions)` — wraps a `Provider` and exposes the `ddb_*`
namespace. `options` is optional and every field has a default; the one worth knowing about is
`monotonicReads`.

| Option | Default | What it does |
| --- | --- | --- |
| `monotonicReads` | `true` | Carry the highest version this client has been shown forward as a floor under which no later read may be served. See [Monotonic reads](#monotonic-reads-db-09) below. |

### Monotonic reads (DB-09)

**This is on by default and it changes which failure you can get, so it is documented before the
methods rather than after them.**

A read carries `minVersion`, the lower bound, and the node honours it exactly: every row it returns
reflects at least that block. That bounds read-your-**writes**. It says nothing about
read-**monotonicity** — so two successive reads carrying the same token, landing on two different
ingress nodes, can straddle a write and go backwards, the second answer older than the first, with
every read inside the node's contract. Measured on the live chain on 2026-12-21.

The defence is a second number. A versioned read reports `servedVersion`, the upper bound on the rows
it returned, and an applied commit reports a `readToken`. The client banks the highest of them as a
**session read floor** and sends it as `minVersion` on every later read.

```typescript
const v = await ddb.selectVersioned(db, 'orders');
v.dataVersion    // LOWER bound: the node's applied frontier. The OCC read version is built from this.
v.servedVersion  // UPPER bound: no row above it. This is what gets carried forward.

ddb.readFloor            // '48' — the floor, decimal, or undefined before anything published one
ddb.setReadFloor('48')   // raise it by hand; MONOTONIC (a lower value is ignored, not applied)
ddb.resetReadFloor()     // forget it — a genuinely new session
```

`setReadFloor` **throws** on a value that is not a block number, because its job is carrying a floor
across a serialization boundary (a worker message, `localStorage`, a page reload) and silently
ignoring a malformed one would leave you reading with no floor while believing the session was
pinned. It accepts `undefined` as a no-op, so `b.setReadFloor(a.readFloor)` — the hand-off it exists
for — compiles when the source client has no floor yet.

**What it costs.** A read that cannot reach the floor is **refused** with
`DDB_READ_DEADLINE_CODE` (`-32061`) instead of answered with older data. That is a change in *which*
failure is possible, not in *whether* one is. The node waits up to its own default (5 s, or your
`waitMs`) first. The SDK does not retry for you:

```typescript
try {
  await ddb.select(db, 'orders');
} catch (e: any) {
  if (e.code === DDB_READ_DEADLINE_CODE) { /* retry, raise waitMs, or pass an explicit minVersion */ }
}
```

**The escapes, in increasing order of bluntness:**

| | |
| --- | --- |
| one call | pass an explicit `minVersion` — including `0`, which always wins over the floor |
| one call | pass a larger `waitMs` |
| the session | `ddb.resetReadFloor()` |
| the client | `new Ddb(provider, { monotonicReads: false })` — reverts to pre-3.2.0 behaviour exactly |

`monotonicReads: false` stops the floor being **applied**, not **tracked**: `readFloor` still reports
it, so a caller who opts out of automatic injection can still hand it somewhere.

**A client with no floor yet sends byte-identically what it sent before**, so nothing changes until
the first versioned read or applied commit.

**What this deliberately does NOT do:** it never raises `readVersion`, the OCC token a write carries;
that stays on `dataVersion`. `txnReadVerdict` refuses a transaction only when a key it read was
written at a block *above* the read version, so a **higher** read version detects **fewer** conflicts
and admits transactions consensus must refuse. A spurious refusal is retryable; a spurious admission
is a silent OCC hole. The direction matters, so it is stated here rather than left to be rediscovered.

### `static deriveDbName(contractAddress)`

- **Signature:** `Ddb.deriveDbName(contractAddress: string): string`
- **Returns:** `'c_' + the address, lowercased, without `0x`` (the node's ddbschema.DeriveDbName).
- **Throws:** on an empty or non-hex address, rather than deriving a schema that cannot exist.
- **Use:** the `db_name` argument for every schema-scoped method except `createSchemaSigned`.

### `updateSchemaSigned(signer, schemaName, definition, opts?)`

- **Signature:** `updateSchemaSigned(signer: DdbSignerLike, schemaName: string, definition: string | ContractDefinition, opts?: DdbUpdateSchemaOptions): Promise<string>`
  (`DdbUpdateSchemaOptions` = `DdbSignOptions` + `supersedes?` + `deployed?`, see "Retyping a procedure" below)
- **Op type:** `updateschema` (`inter.DdbUpdateSchema` = 1).
- **`schemaName`:** the DERIVED `db_name` (`Ddb.deriveDbName(address)`), not the contract name — unlike
  `createSchemaSigned`, this names a contract that already exists.
- **`definition`:** the FULL new contract definition, not a diff. A typed object is validated
  client-side first and throws synchronously on a malformed `point_write`.
- **Additive only.** The node accepts a new column, table, procedure or role and refuses dropping a
  column, changing a type or constraint, and dropping a table or procedure. Role assignments carry
  forward to the new version.
- **Returns:** the endorsement `requestId` (track with `waitForEndorsement`).

> Upgrade is the only way a deployed data contract ever changes: schema evolution is strictly
> additive and `DdbDeleteSchema` is refused by the node. Design contracts as permanent.

#### Retyping a procedure: `supersedes` (DB-02i, gated)

A procedure's parameter list is fixed: the node refuses an upgrade that changes a deployed
procedure's parameter types, parameter names, parameter count or name case, because the upgrade's
`CREATE OR REPLACE` would leave the old function callable. The portable way is a NEW procedure name.

On a network running **`ddb-signature-supersede`** (Upgrades3 slot 7; it ships FeatureNotReady and is
scheduled by the owner through the Timelock — `nec_rules` reports it), an upgrade may retype a
procedure in place by signing a `supersedes` list: each deployed signature the new definition leaves
undeclared, as `{ name, params }` with the procedure's name exactly as deployed and its OLD parameter
TYPES in order. Every endorser requires the list to equal that change set (no entry missing, no
extra entry); the upgrade then runs `DROP FUNCTION IF EXISTS "<db>"."<name>"(<old types>)` for each
entry before re-creating the procedures, so the declared function is the only one a call can reach.

```typescript
import { Ddb, deriveSupersedes, type ContractDefinition } from '@ncog/necjs';

// deployedV1: the definition the network holds now (the contract's current version).
const v2: ContractDefinition = { ...deployedV1, version: '2', procedures: [
  { name: 'transfer', params: [{ name: 'from_acct', type: 'text' }, { name: 'amount', type: 'numeric' }], body: '…' },
] };

// Derive the list from the deployed and the new definitions ...
await ddb.updateSchemaSigned(key, Ddb.deriveDbName(v2.contract_address!), v2, { deployed: deployedV1 });
// ... or pass it explicitly (checked against `deployed` when both are given):
await ddb.updateSchemaSigned(key, dbName, v2, { supersedes: [{ name: 'transfer', params: ['text', 'bigint'] }] });

deriveSupersedes(deployedV1, v2); // [{ name: 'transfer', params: ['text', 'bigint'] }]
```

- A list that comes out **empty is not sent**: the payload is then byte-identical to what an earlier
  SDK signs, so `deployed` is safe to pass on every upgrade.
- A network **without** the flag refuses an upgrade carrying a non-empty list (it would land without
  the DROP). Declare the new parameter list under a new name there.
- A malformed list, a list that does not match `deployed`, or a definition that already carries
  `supersedes` while an option is given, throws synchronously before any node call.
- `createSchemaSigned` refuses a definition carrying a non-empty `supersedes`: a deploy supersedes
  nothing.
- Helpers (exported): `deriveSupersedes(deployed, next)`, `validateSupersedes(list): string[]`,
  `withSupersedes(definition, { supersedes?, deployed? })`. `validateContractDefinition` also reports a
  malformed `supersedes`.

### Writes — client-signed (production path)

#### `createSchemaSigned(signer, contractName, definition, opts?)`

- **Signature:** `createSchemaSigned(signer: DdbSignerLike, schemaName: string, definition: string | ContractDefinition, opts?: DdbSignOptions): Promise<string>`
- **Params:**
  - `signer` — a raw `0x`-hex ML-DSA-87 private key (scripts, CI), or a `DdbSigner` (wallets and
    hardware devices; see below).
  - `schemaName` — the raw **contract name**.
  - `definition` — a raw JSON string **or** a typed `ContractDefinition`.
  - `opts?` — `DdbSignOptions` (`timestamp`, `gasLimit`, `nonce`).
- **Returns:** the endorsement `requestId` (`0x`-hex string).
- **Notes:** when `definition` is a typed object, `validateContractDefinition` runs client-side first
  and this method **throws** if `errors` is non-empty (a malformed `point_write` the node would
  reject at endorsement). A raw JSON string is submitted as-is (not pre-validated).

#### `callProcedureSigned(signer, dbName, procedure, args?, opts?)`

- **Signature:** `callProcedureSigned(signer: DdbSignerLike, schemaName: string, procedure: string, args?: string[], opts?: DdbSignOptions): Promise<string>`
- **Params:** `dbName` is the derived `db_name`; `procedure` is the procedure name; `args` is an
  array of **string** arguments (defaults to `[]`).
- **Returns:** the endorsement `requestId`.

#### `grantRoleSigned(signer, dbName, role, account, opts?)` / `revokeRoleSigned(...)`

- **Signature:** `grantRoleSigned(signer: DdbSignerLike, schemaName: string, role: string, account: string, opts?: DdbSignOptions): Promise<string>`
- **Params:** `dbName` is the derived `db_name`; `role` is the role name; `account` is the target
  address. Admin-gated on the node.
- **Returns:** the endorsement `requestId`.

#### `waitForEndorsement(requestId, opts?)`

- **Signature:** `waitForEndorsement(requestId: string, opts?: { intervalMs?: number; timeoutMs?: number }): Promise<DdbEndorsementStatus>`
- **Behavior:** polls `getEndorsementStatus(requestId)` every `intervalMs` (default `1000`) until the
  status is committed/finalized/applied, then resolves with the final `DdbEndorsementStatus`.
- **Defaults:** `intervalMs = 1000`, `timeoutMs = 60000`. **Rejects** on timeout.

### Writes — legacy server-signed (DEPRECATED)

| Method | Signature |
| --- | --- |
| `createSchema` | `createSchema(from: string, schemaName: string, definition: string \| ContractDefinition): Promise<string>` |
| `callProcedure` | `callProcedure(from: string, schemaName: string, procedure: string, args?: string[]): Promise<string>` |
| `grantRole` | `grantRole(from: string, schemaName: string, role: string, account: string): Promise<string>` |
| `revokeRole` | `revokeRole(from: string, schemaName: string, role: string, account: string): Promise<string>` |

Each takes a bare `from`, requires the node to run `NEC_DDB_ALLOW_LOCAL_SIGN=1`, fails closed on a
default node, and warns once per process. Use the `*Signed` equivalents instead.

### Reads (this node's Postgres; no consensus)

#### `getSchema(contractAddress)`

- **Signature:** `getSchema(contractAddress: string): Promise<DdbSchemaInfo>`
- **Takes the CONTRACT ADDRESS, not the derived `db_name`** — the one read method that does. The node
  resolves it with `SELECT ... FROM contracts WHERE contract_address = $1` and has no `db_name` branch,
  so a derived `c_<40 hex>` name matches nothing and you get
  `schema not found for contract address: c_...`. (The RPC parameter is *named* `schemaName` on the
  wire, which is what makes this easy to get wrong.)
- **Returns:** the contract-schema descriptor(s) for that address (all contracts when the value is `''`).

#### `select(dbName, tableName, opts?)`

- **Signature:** `select(schemaName: string, tableName: string, opts?: DdbQueryOptions): Promise<DdbRow[]>`
- **Params:** `opts` supports `filters`, `orderBy`, `orderDir`, `limit`, `offset`.
- **Returns:** an array of rows (`DdbRow = Record<string, unknown>`).

#### `query(dbName, tableName, limit?)`

- **Signature:** `query(schemaName: string, tableName: string, limit?: number): Promise<DdbRow[]>`
- **Params:** `limit` defaults to `100`. A simple unfiltered fetch of up to `limit` rows.

#### Exact int64 reads: `exactNumbers` (DB-02, opt-in)

A plain read returns a `bigint` (int8) column as a JSON number, so any value beyond 2^53 is ROUNDED by
`JSON.parse` (2^53+1 reads back as 2^53; -2^63 and 2^63-1 are not representable). Ask for the exact form:

```ts
const rows = await ddb.select(db, 'nums', { exactNumbers: true });     // also selectVersioned / signedSelect
const q    = await ddb.query(db, 'nums', 100, undefined, { exactNumbers: true });
const p    = await ddb.callReadProcedure(db, 'stats', ['1'], undefined, { exactNumbers: true });
// signedCallReadProcedure(signer, db, proc, args, opts, consistency, { exactNumbers: true })
rows[0].big; // 9007199254740993n -- a bigint
```

- int8 columns (including `count(*)` and other int8 results) are `bigint`; NULL stays `null`.
- numeric columns stay decimal strings (they always were); int4/int2 stay numbers; a text column that holds
  digits stays a string -- the node reports each column's type, and only int8 is converted.
- Without the flag nothing changes: the same request bytes go to the node and the same rows come back.
- A node that predates the flag answers the plain rows; the SDK then throws an error with
  `code === DDB_EXACT_NUMBERS_UNSUPPORTED` instead of returning possibly-rounded values as exact.
- A reply whose rows carry a key the `columns` list does not name is refused (that value was not rendered
  exactly), and so is a result where two columns share a name with different types (a join's two `id`s):
  alias one of them in the query.
- `ddbExactRows(method, response)` decodes the node's `{columns, rows}` answer for callers with their own transport.

### Status / introspection

| Method | Signature | Returns |
| --- | --- | --- |
| `getValidators` | `getValidators(): Promise<DdbValidatorSet>` | The DDB committee + BFT threshold |
| `getEndorsementStatus` | `getEndorsementStatus(requestId: string): Promise<DdbEndorsementStatus>` | Endorsement status for a `requestId` |
| `getConsensusStats` | `getConsensusStats(): Promise<DdbConsensusStats>` | Dual-consensus counters |
| `getStats` | `getStats(): Promise<DdbStorageStats>` | This node's DDB storage counters |
| `getStateAcc` | `getStateAcc(schemaName: string): Promise<{ acc: string; sum: string; ops: string }>` | Node-local per-contract state accumulator (row-lock diagnostic); `schemaName` = derived `db_name`. Errors under the `linear` state-hash mode |
| `shadowStatus` | `shadowStatus(): Promise<{ mode: string; checks: string; mismatches: string }>` | Node-local state-hash mode + shadow-soak counters (`mode` is `'linear' \| 'shadow' \| 'lt'`) |

---

## 3. Typed shapes (read/status responses)

```typescript
type DdbFilterOp = '=' | '!=' | '<' | '>' | '<=' | '>=' | 'like' | 'ilike' | 'in' | (string & {});

interface DdbFilter {
  column: string;
  op: DdbFilterOp;
  value: string;
}

interface DdbQueryOptions {
  filters?: DdbFilter[];
  orderBy?: string;
  orderDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

interface DdbSignOptions {
  timestamp?: number;        // unix seconds; defaults to now
  gasLimit?: number;         // defaults to 100000
  nonce?: number | bigint;   // defaults to 8 cryptographically random bytes
}

type DdbRow = Record<string, unknown>;

interface DdbSchemaInfo {
  contracts?: Array<Record<string, unknown>>;
  [k: string]: unknown;
}

interface DdbEndorsementStatus {
  requestId: string;
  status: string; // e.g. "pending" | "endorsed" | "committed" | "failed" (node-defined)
  request?: { operation: number; schemaName: string; requester: string; timestamp: number };
  endorsement?: { operationHash: string; dataHash: string; signatures: number; validators: number; timestamp: number };
  error?: string;
  [k: string]: unknown;
}

interface DdbConsensusStats {
  pendingRequests: number;
  completedEndorsements: number;
  validatorCount: number;
  threshold: number;
}

interface DdbValidatorSet {
  validators: string[];
  count: number;
  threshold: number;
}

interface DdbStorageStats {
  schemaCount: number;
  tableCount: number;
  operationCount: number;
}
```

> `DdbSignOptions.timestamp`, `.gasLimit` and `.nonce` are all part of the signed canonical hash — the node
> uses exactly these values. Override them only for deterministic tests, not in normal use.

---

## 4. `ContractDefinition` authoring surface

Every field name is **snake_case** because a `ContractDefinition` serializes directly to the node's
wire JSON.

```typescript
interface ContractDefinition {
  contract_name: string;                                       // required — the contract name
  type?: string;                                               // classification, e.g. "ddbPool" (usually omitted)
  author?: string;
  description?: string;
  version?: string;
  contract_address?: string;                                   // used with contract_name to derive db_name
  schema: DdbSchemaDef;                                        // required — table definitions
  procedures?: DdbProcedureDef[];
  roles?: string[];
  role_assignments?: Record<string, string[]>;                // role -> account addresses
  procedure_access?: { procedure: string; allowed_roles: string[] }[];
  gas_policy?: DdbGasPolicy;                                   // omit to inherit the network default
  block_info?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

interface DdbSchemaDef {
  tables: DdbTableDef[];
}

interface DdbTableDef {
  name: string;
  columns: DdbColumnDef[];
  indexes?: DdbIndexDef[];
}

interface DdbColumnDef {
  name: string;
  type: string;
  constraints?: string[]; // e.g. ["primary key", "not null"] — case-insensitive
}

interface DdbIndexDef {
  name: string;
  columns: string[];
}

interface DdbProcedureDef {
  name: string;
  params: DdbParameterDef[];
  returns?: string;
  body: string;                 // the SQL body; parameters referenced as $paramName
  role_required?: string;
  point_write?: DdbPointWrite;  // present => POINT op (per-row parallelism); absent => predicate op (table lane)
}

interface DdbParameterDef {
  name: string;
  type: string;
}

interface DdbPointWrite {
  table: string;
  op: 'insert' | 'update' | 'delete' | 'upsert';
  pk: DdbPKBinding[];           // one binding per PK column of `table`, in the table's PK column order
}

interface DdbPKBinding {
  column: string;               // a PRIMARY KEY column of the point_write table
  param: string;                // a declared parameter of the procedure supplying that column's value
}

interface DdbGasPolicy {
  base_cost?: number;
  per_row_read?: number;
  per_row_written?: number;
  per_index_used?: number;
  max_gas_per_tx?: number;
}
```

> **Default gas policy.** Omitting `gas_policy` makes the node apply its default:
> `{ base_cost: 100, per_row_read: 1, per_row_written: 5, per_index_used: 2, max_gas_per_tx: 100000 }`.

---

## 5. Point ops & row-lock eligibility

A `DdbProcedureDef` can carry a **`point_write`** declaration, making it a **POINT op**: the node
derives the exact written row from the call arguments **without executing the body**, which enables
per-row parallelism. Point ops to *different* rows of the same contract apply in parallel; writes to
the *same* row serialize.

A contract is **row-lock-eligible** — and gets that parallelism — **iff every mutating procedure is a
valid point op**. A single mutating procedure without a valid `point_write` drops the whole contract
back to the classic per-contract lane. (Read-only, non-mutating procedures do not affect
eligibility.)

### 5.1 Point-op rules

For a `point_write` to be valid (all enforced by `validatePointWrite`, mirrored from the node):

1. `op` ∈ `insert | update | delete | upsert`.
2. `pk` has exactly one binding **per primary-key column** of `table`, in the **table's PK column
   order**; each binding's `column` must match the PK column at that position and each `param` must
   be a declared parameter of the procedure.
3. The PK is **natural** — a `serial` primary-key column is rejected (node-non-deterministic).
4. The body's leading verb must match the op: `insert`/`upsert` → body begins with `INSERT`;
   `update` → `UPDATE`; `delete` → `DELETE`.
5. **Every** bound PK param must be referenced (`$param`) in the body.
6. The body may use **exact primary-key equality only** — no `OR`, `LIKE`, `ILIKE`, `BETWEEN`,
   `IN (...)`, `<`, `>`, `!=`, or `<>` predicates (any of these implies more than one row).

### 5.2 Build-time validation helpers

```typescript
// Full report:
validateContractDefinition(def): { eligible: boolean; errors: string[] };

// Boolean shortcut (eligible only):
isRowLockEligible(def): boolean;

// Lower-level building blocks (also exported):
validatePointWrite(proc, tablesByName): string[];  // [] = valid or no declaration
tablePKColumns(table): string[];                    // PK column names, in declared order
isMutatingBody(body): boolean;                      // does a body mutate? (fails toward "mutating")
maskSQLLiterals(body): string | null;               // masks quoted spans; null = unterminated quote
```

- `errors` lists every malformed `point_write` (which the node would reject at endorsement).
- `eligible` is `true` only when every mutating procedure is a valid point op.
- A **non-eligible** contract with an **empty** `errors` array still deploys — it just runs on the
  classic lane. A contract whose `errors` array is **non-empty** is rejected: `createSchemaSigned`
  runs this check on a typed object and **throws** before submitting.

### 5.3 Row-lock-eligible example (`balances`)

A `balances` table keyed by a natural PK (`account`), with an `update` point op and an `upsert`
point op:

```typescript
import { validateContractDefinition, type ContractDefinition } from '@ncog/necjs';

const CONTRACT_ADDRESS = '0x0000000000000000000000000000000000abcdef';

const balances: ContractDefinition = {
  contract_name: 'balances',
  contract_address: CONTRACT_ADDRESS,
  version: '1.0.0',
  description: 'Per-account NEC balances with per-row parallel writes.',
  schema: {
    tables: [
      {
        name: 'balances',
        columns: [
          // Natural (non-serial) primary key — required for a point op.
          { name: 'account', type: 'text', constraints: ['primary key', 'not null'] },
          { name: 'balance', type: 'numeric', constraints: ['not null'] },
        ],
      },
    ],
  },
  procedures: [
    {
      name: 'setBalance',
      params: [
        { name: 'account', type: 'text' },
        { name: 'amount', type: 'numeric' },
      ],
      // Leads with UPDATE; exact-PK equality only; references every bound param.
      body: 'UPDATE balances SET balance = $amount WHERE account = $account',
      point_write: {
        table: 'balances',
        op: 'update',
        pk: [{ column: 'account', param: 'account' }],
      },
    },
    {
      name: 'upsertBalance',
      params: [
        { name: 'account', type: 'text' },
        { name: 'amount', type: 'numeric' },
      ],
      // upsert => body must begin with INSERT.
      body: 'INSERT INTO balances (account, balance) VALUES ($account, $amount) ' +
            'ON CONFLICT (account) DO UPDATE SET balance = $amount',
      point_write: {
        table: 'balances',
        op: 'upsert',
        pk: [{ column: 'account', param: 'account' }],
      },
    },
  ],
  roles: ['admin'],
  role_assignments: { admin: [CONTRACT_ADDRESS] },
};

const { eligible, errors } = validateContractDefinition(balances);
// eligible === true
// errors   === []
```

### 5.4 Contrasting NOT-eligible example (and why)

Add one mutating procedure **without** a `point_write` — a range-predicate bulk update — and the
whole contract loses eligibility, though it still deploys:

```typescript
const notEligible: ContractDefinition = {
  ...balances,
  procedures: [
    ...(balances.procedures ?? []),
    {
      name: 'zeroSmallBalances',
      params: [{ name: 'threshold', type: 'numeric' }],
      // A predicate mutator (matches many rows) with NO point_write.
      body: 'UPDATE balances SET balance = 0 WHERE balance < $threshold',
    },
  ],
};

const report = validateContractDefinition(notEligible);
// report.eligible === false   (a mutating procedure is not a point op)
// report.errors   === []      (nothing malformed — it just falls back to the classic lane)
```

A different failure mode is a **broken** `point_write` — e.g. a body that uses a range predicate
instead of PK equality:

```typescript
const broken: ContractDefinition = {
  ...balances,
  procedures: [
    {
      name: 'setBalance',
      params: [
        { name: 'account', type: 'text' },
        { name: 'amount', type: 'numeric' },
      ],
      // References $account, but the '> 0' is a non-point predicate.
      body: 'UPDATE balances SET balance = $amount WHERE account = $account AND balance > 0',
      point_write: {
        table: 'balances',
        op: 'update',
        pk: [{ column: 'account', param: 'account' }],
      },
    },
  ],
};

const brokenReport = validateContractDefinition(broken);
// brokenReport.eligible === false
// brokenReport.errors   === [
//   'procedure "setBalance" point_write body uses a non-point predicate — a point op must match exactly one row by primary-key equality'
// ]
// => createSchemaSigned(signer, 'balances', broken) THROWS before submitting.
```

---

## 6. Signing without handing over the key

Every `*Signed` method takes a `DdbSignerLike`: either a raw private key, or a `DdbSigner`.

```typescript
interface DdbSigner {
  getAddress(): string | Promise<string>;          // keccak256(rawMLDSAPubKey)[12:]
  getPublicKey(): Uint8Array | Promise<Uint8Array>; // raw ML-DSA-87 public key
  signDdbHash(hash: Uint8Array): Uint8Array | Promise<Uint8Array>; // sign the 32 bytes AS GIVEN
}
```

The raw-key form stays supported and is right for scripts and CI. It is wrong for a wallet: an
extension, a mobile wallet or a hardware device holds the key precisely so that nothing else sees it.

Three things the implementation must get right, each of which the node checks:

- **The address is the ML-DSA one.** `keccak256(rawMLDSAPublicKey)[12:]`, matching
  `cryptod.PubkeyToAddress`. It is **not** the ML-KEM-derived data-wallet address; the node compares
  `op.From` against the public key you send and rejects a mismatch.
- **`signDdbHash` signs its argument as-is.** It is already the canonical operation hash. Do **not**
  apply the EIP-191 personal-message prefix — reusing a `personal_sign` code path here signs the wrong
  digest and the operation is rejected.
- **Stamp `opts.timestamp` at approval, not at request.** Endorsement refuses an operation older than
  15 minutes or more than 5 minutes in the future, and an approval sheet can sit open longer than that.

### Signing across a process boundary

When the signature has to be produced somewhere the SDK cannot call into, build and submit separately:

```typescript
import { buildDdbOp, Ddb } from '@ncog/necjs';

const prepared = buildDdbOp('callprocedure', dbName, { procedure: 'addUser', args: ['alice'] },
                            from, callerPubKey, { timestamp: Math.floor(Date.now() / 1000) });

const signature = await device.sign(prepared.hash);   // 32 bytes out, signature back

const requestId = await ddb.submitSignedOp(prepared, signature);
await ddb.waitForEndorsement(requestId);
```

`prepared.envelope` is the complete `ddb_submitSignedOp` payload except `callerSig`, and
`prepared.requestId` is the handle to poll — both fixed at build time, so the nonce and timestamp the
signature covers are the ones that get submitted.

## 7. Advanced: manual canonical hashing

For callers that sign an operation manually (the `*Signed` methods do this for you), the SDK exports
the exact canonical encoders the chain recomputes:

```typescript
import { canonicalDdbOperationHash, canonicalDdbRequestId } from '@ncog/necjs';

// keccak256("NEC-DDB-OP\x01" ‖ typeByte ‖ len(schemaName) ‖ len(data) ‖ from(20B) ‖ u64(ts) ‖ u64(gasLimit) ‖ u64(nonce))
//
// The nonce is the LAST field. Omitting it, or moving it, produces a hash the chain does not
// reproduce, and the operation is rejected with "caller signature verification failed".
canonicalDdbOperationHash(
  typeByte: number,        // op-type tag: createschema=0, callprocedure=7, grantrole=8, revokerole=9
  schemaName: string,
  data: Uint8Array,        // the EXACT compact-JSON payload bytes
  fromAddr: string,        // 20-byte hex
  timestamp: number | bigint,
  gasLimit: number | bigint,
  nonce: number | bigint,  // replay protection; MUST be fresh per submission
): Uint8Array;

// keccak256(canonicalOperationBytes ‖ requester) — the requestId the *Signed methods return.
canonicalDdbRequestId(
  typeByte: number,
  schemaName: string,
  data: Uint8Array,
  fromAddr: string,
  timestamp: number | bigint,
  gasLimit: number | bigint,
  nonce: number | bigint,  // the SAME nonce you signed with
  requester: string,       // 20-byte hex
): Uint8Array;
```

Both are consensus-critical and pinned by a golden vector against the node's canonical encoding.

---

## 8. End-to-end: deploy, track, read

```typescript
import { Provider, Ddb, type ContractDefinition } from '@ncog/necjs';

const provider = new Provider('http://127.0.0.1:18545');
const ddb = new Ddb(provider);

const PRIVATE_KEY = '0x...';                                        // caller's ML-DSA-87 private key
const CONTRACT_ADDRESS = '0x0000000000000000000000000000000000abcdef';

// 1. Deploy the schema (takes the raw CONTRACT NAME). Throws if the typed def has errors.
const deployReq = await ddb.createSchemaSigned(PRIVATE_KEY, 'balances', balances /* : ContractDefinition */);
await ddb.waitForEndorsement(deployReq);

// 2. Every later call uses the DERIVED db_name.
const dbName = Ddb.deriveDbName(CONTRACT_ADDRESS);                  // 'c_<40 hex>'

// 3. Call a point-op procedure (args are strings).
const callReq = await ddb.callProcedureSigned(PRIVATE_KEY, dbName, 'upsertBalance', ['alice', '100']);
await ddb.waitForEndorsement(callReq);

// 4. Read back (local Postgres; no consensus).
const rows = await ddb.select(dbName, 'balances', {
  filters: [{ column: 'account', op: '=', value: 'alice' }],
  limit: 1,
});
console.log(rows); // [{ account: 'alice', balance: '100' }]
```

See the runnable examples in `examples/ddb-deploy-pointwrite.ts` and `examples/ddb-procedure.ts`.

---

## 9. Transactions (DB-01)

A DDB transaction is an **atomic batch**: up to 4 operations by **one caller** on **one database**, committed in ONE commit transaction that applies all of them or none. It can carry a **read set**: rows (or the whole database) the transaction read at a **read version**, which is a DB-03 read token such as the `readToken` from `waitForCommitted` or the `dataVersion` from a versioned read. If any row in the read set was written after that version, block validity refuses the whole transaction as a **retryable conflict**.

There are no interactive `begin`/`commit` sessions. Read first, then submit the writes together with what you read.

Transactions are signed under operation preimage **v2** only, so `submitTransactionSigned` refuses on a network where `ddb-op-preimage-v2` is not active. On the network they also need `ddb-transactions` active. Until then the node skips a transaction commit rather than forking.

| Function | What it does |
| --- | --- |
| `ddb.submitTransactionSigned(signer, members, opts?)` | Signs every member and submits them via `ddb_submitSignedTransaction`. Returns `{ id, commitTxHash, operationHashes }`. |
| `ddb.runTransaction(signer, attempt, opts?)` | Calls `attempt(n)` to (re)read and return `{ members, readVersion, reads }`, submits, and waits for the commit. It retries on a retryable skip, up to `maxAttempts` (default 3), and throws on any other skip. |
| `buildDdbTransaction(members, from, callerPubKey, opts)` | Offline builder: the id plus one `{ hash, envelope }` per member, for a signer outside the SDK. Submit the signed result with `ddb.submitSignedTransaction(prepared, signatures)`. |
| `isRetryableDdbTxnSkip(reason)` | Returns true for `txn_read_conflict`, `txn_read_too_old`, `row_lock_lost` and `state_chain_break`. |
| `canonicalDdbTxnId`, `canonicalDdbTxnMemberHash` | The exact hashes the node verifies, pinned to the node's vectors. |

Read-set rules: a row read names `table` plus its primary-key values (use `null` for a NULL key part). A read with no `table` covers the whole database. Any general-lane (non-point) write to the database after the read version conflicts with every read.

```ts
const out = await ddb.runTransaction(PRIVATE_KEY, async () => {
  const { rows, dataVersion } = await ddb.selectVersioned(dbName, 'balances', { filters: [{ column: 'account', op: '=', value: 'alice' }] });
  if (Number(rows[0].balance) < 10) throw new Error('insufficient funds');
  return {
    readVersion: dataVersion,
    reads: [{ table: 'balances', pk: ['alice'] }],
    members: [
      { typeName: 'callprocedure', schemaName: dbName, data: { procedure: 'debit', args: ['alice', '10'] } },
      { typeName: 'callprocedure', schemaName: dbName, data: { procedure: 'credit', args: ['bob', '10'] } },
    ],
  };
});
console.log(out.id, out.readToken, out.attempts);
```

After a disconnect, each member's operation hash (`operationHashes`) resolves the whole transaction's outcome through `ddb_getOperationStatus`.

### 9.1 Routing a contract's predicate writes (SEC-12b)

Once `ddb-recomputable-anchor` is active, every validator recomputes each contract's anchored state hash from the attested write-sets. A **predicate** (general-lane) write must then link on the anchor its leader last saw applied. Two predicate writes to the **same contract** submitted through **different** validators at the same moment can race: the later one is skipped as `state_chain_break`. The skip is retryable and nothing is lost, but it costs a round.

- **Send one contract's predicate writes through one node** (one `Ddb` instance / one RPC endpoint) where you can.
- Point writes (row-lock procedures) are unaffected. Batching several operations into one transaction or batch also avoids the race.
- Treat `state_chain_break` as retryable, as `runTransaction` already does (`isRetryableDdbTxnSkip`).

## Private commitment API

The gated PLACE-03 offline builder and its transport boundaries are documented in
[Private commitment builder](DDB_PRIVATE_COMMITMENT_REFERENCE.md).
The offline operation10 preparation/final-signing helpers are documented in
[Digest-key rotation](DDB_DIGEST_ROTATION_REFERENCE.md).
