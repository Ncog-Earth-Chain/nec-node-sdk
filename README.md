<div align="center">
  <img src="https://raw.githubusercontent.com/Ncog-Earth-Chain/nec-node-sdk/main/assets/companyLogo.png" alt="Company Logo" width="400" />
</div>

# NEC BLOCKCHAIN SDK

## RPC endpoints — read this first

Every example below connects to the **public NCOG testnet**. No signup, no local node, no key:

```
https://chain-api-test.ncog.com/rpc       JSON-RPC    chainId 2570 (0xa0a)
wss://chain-api-test.ncog.com/ws          WebSocket
https://chain-api-test.ncog.com/graphql   GraphQL
https://chain-api-test.ncog.com/faucet    Faucet (test NEC)
https://chain-api-test.ncog.com/healthz   Health
https://explorer-test.ncog.com            Explorer
```

`GET https://chain-api-test.ncog.com/` returns that same list as JSON, and it is the copy to trust: a
hostname written into a README can go stale, the index the host itself serves cannot.

Paste this before you debug anything else — if it does not answer, nothing below will either:

```bash
curl -s -X POST https://chain-api-test.ncog.com/rpc \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}'
# {"jsonrpc":"2.0","id":1,"result":"0xa0a"}
```

It is a **disposable testnet**. Balances and state may be reset without notice, so keep nothing there
you would miss, and never send it a key that holds anything real.

**If you have `https://rpc.ncog.earth` in a project, that is why every call failed at DNS.** That
hostname does not resolve and never will — it is NXDOMAIN, not down. Replace it with the `/rpc` URL
above. Earlier versions of these docs named it, and an earlier version of this README responded to
that by giving no public endpoint at all, which left every reader needing to build a node before they
could run one line. That is fixed: the endpoint above is live and these examples are run against it.

### Running against your own node instead

A local node is still the right answer for development, and nothing here requires the public testnet.
See `ncogearthchain/docs/operations/DEMO_RUNBOOK.md` in the chain repository:
`scripts/run-local-testbed.sh up` brings up a two-validator network with RPC on `127.0.0.1:18645` and
`:18646`, and a single node serves `18545` by default. Swap the URL in any example for
`http://127.0.0.1:18545`.

**The port is 18545, not 8545.** `DefaultHTTPPort` is 18545 in the node launcher; 8545 is geth's
port and no NCOG node listens on it.


**The all-in-one JavaScript/TypeScript SDK for building apps on the NCOG Earth Chain.**  
Supports Node.js, browsers, React, Next.js, Vite, and React Native.  
Includes post-quantum cryptography, wallet management, contract interaction, extension wallet support, contract deployment, and real-time subscriptions.

### Key Features

- **Multi-Platform Support**: Node.js, Browser, React Native, React, Next.js, Vite
- **Post-Quantum Cryptography**: MLKEM and MLDSA87 algorithms via WebAssembly
- **Smart Contract Integration**: Deploy, interact, and manage smart contracts
- **Wallet Management**: Private key wallets and browser extension integration
- **Real-time Subscriptions**: WebSocket-based blockchain event monitoring
- **Ethereum Compatibility**: JSON-RPC protocol support
- **TypeScript Support**: Full type definitions and IntelliSense

### Package Information

- **Name**: `@ncog/necjs`
- **License**: MIT
- **Repository**: https://github.com/Ncog-Earth-Chain/nec-node-sdk
- **Author**: developer@ncog.earth
- **Node.js Requirement**: >=16.0.0

---

## Documentation Index

### Platform-Specific Guides
- [Framework Integration](docs/FRAMEWORK_INTEGRATION.md) - React, Next.js, Vite setup
- [Node.js Integration](docs/NODEJS_INTEGRATION.md) - Node.js specific setup
- [NestJS Integration](docs/NESTJS_INTEGRATION.md) - NestJS framework integration
- [React Native Setup Guide](docs/REACT_NATIVE_SETUP_GUIDE.md) - React Native integration

### Function Reference Documentation
- [Provider Function Reference](docs/PROVIDER_FUNCTION_REFERENCE.md) - JSON-RPC client functions
- [Wallet Function Reference](docs/WALLET_FUNCTION_REFERENCE.md) - Wallet and signing functions
- [Contract Function Reference](docs/CONTRACT_FUNCTION_REFERENCE.md) - Smart contract interaction
- [Contract Factory Function Reference](docs/CONTRACT_FACTORY_FUNCTION_REFERENCE.md) - Contract deployment
- [Extension Function Reference](docs/EXTENSION_FUNCTION_REFERENCE.md) - Browser extension integration
- [Subscription Function Reference](docs/SUBSCRIPTION_FUNCTION_REFERENCE.md) - WebSocket subscriptions
- [MLKEM Function Reference](docs/MLKEM_FUNCTION_REFERENCE.md) - Post-quantum cryptography
- [DDB Function Reference](docs/DDB_FUNCTION_REFERENCE.md) - Decentralized database (`ddb_*`) client
- [Utils Function Reference](docs/UTILS_FUNCTION_REFERENCE.md) - Utility functions
- [GraphQL Function Reference](docs/GRAPHQL_FUNCTION_REFERENCE.md) - GraphQL operations

### Specialized Documentation
- [React Native](docs/REACT_NATIVE.md) - React Native specific features
- [Extension Wallet](docs/EXTENSION_WALLET.md) - Browser extension wallet integration


---

## Setup & Installation

### New here? Start with the quickstart

**[QUICKSTART.md](QUICKSTART.md)** — fifteen minutes from `npm install` to a signed transaction on a
live chain and a relational JOIN against the decentralized database. Every command and output in it
came from one real run, including the two `provider.rpc` edges you need to know about before you move
money.

### Prerequisites

- Node.js >= 16.0.0
- npm or yarn package manager

### Installation

#### For End Users

```bash
# Install the package
npm install @ncog/necjs

# Or using yarn
yarn add @ncog/necjs
```

### Requirements

1. **Node.js Environment**
   ```bash
   # Verify Node.js version
   node --version  # Should be >= 16.0.0

2. **Browser Environment**
   - No additional setup required
   - WebAssembly support is automatically handled

3. **React Native Environment**
   - Follow the [React Native Setup Guide](docs/REACT_NATIVE_SETUP_GUIDE.md)
   - Requires additional polyfills and Metro configuration

### Build Configuration

The project uses Rollup for bundling with multiple output formats:

- **CommonJS** (`dist/index.cjs.js`) - Node.js compatibility
- **ES Modules** (`dist/index.esm.js`) - Modern JavaScript
- **UMD** (`dist/index.umd.js`) - Universal module definition
- **Browser-specific** (`dist/index.browser.esm.js`) - Browser optimization
- **React Native** (`dist/index.react-native.esm.js`) - React Native optimization

---
## Use Cases & Examples

### 1. Basic Wallet Operations

```javascript
import { loadWasm, Provider, Wallet } from '@ncog/necjs';

async function basicWalletExample() {
  // Initialize WebAssembly
  await loadWasm();
  
  // Create wallet from private key
  const wallet = await Wallet.create('0x1234567890abcdef...');
  console.log('Wallet address:', wallet.address);
  
  // Connect to blockchain
  const provider = new Provider('https://chain-api-test.ncog.com/rpc');
  
  // Get balance
  const balance = await provider.getBalance(wallet.address);
  console.log('Balance:', balance);
}
```

### 2. Smart Contract Interaction

```javascript
import { Provider, Contract } from '@ncog/necjs';

async function contractExample() {
  const provider = new Provider('https://chain-api-test.ncog.com/rpc');
  
  // Contract ABI and address
  const contractABI = [...];
  const contractAddress = '0x...';
  
  // Create contract instance
  const contract = new Contract(contractAddress, contractABI, provider);
  
  // Call contract function
  const result = await contract.methods.getBalance().call();
  console.log('Contract balance:', result);
}
```

### 3. Contract Deployment

```javascript
import { Provider, ContractFactory, Wallet } from '@ncog/necjs';

async function deployContract() {
  const provider = new Provider('https://chain-api-test.ncog.com/rpc');
  const wallet = await Wallet.create('0x...');
  const signer = wallet.connect(provider); // ML-DSA-87 signer bound to the provider
  
  // Contract bytecode and ABI
  const contractBytecode = '0x...';
  const contractABI = [...];
  
  // Deploy contract. ContractFactory ctor is (abi, bytecode, provider, signer);
  // deploy() takes an ARRAY of constructor args and resolves to a Contract instance.
  const factory = new ContractFactory(contractABI, contractBytecode, provider, signer);
  const contract = await factory.deploy(['Constructor Parameter']);
  
  console.log('Deployed contract address:', contract.address);
}
```

### 4. Browser Extension Integration

```javascript
import { Provider, ExtensionSigner } from '@ncog/necjs';

async function extensionExample() {
  if (window.ncogWallet) {
    const provider = new Provider('https://chain-api-test.ncog.com/rpc');
    const signer = new ExtensionSigner(window.ncogWallet, provider);
    
    const address = await signer.getAddress();
    console.log('Extension wallet address:', address);
    
    // Send transaction (ExtensionSigner requires to, value, and gasPrice;
    // value is in wei — the extension does not auto-convert it)
    const tx = await signer.sendTransaction({
      to: '0x...',
      value: '1000000000000000000', // 1 NEC (in wei)
      gasPrice: await provider.getGasPrice()
    });
  }
}
```

### 5. Real-time Subscriptions

```javascript
import { Subscription } from '@ncog/necjs';

async function subscriptionExample() {
  // Subscription takes a WebSocket URL and must be connected before subscribing.
  const subscription = new Subscription('wss://chain-api-test.ncog.com/ws');
  await subscription.connect();
  
  // subscribe(subType, params[], handler) -> resolves to a subscription id.
  // Subscribe to new blocks (no extra params).
  const blockSub = await subscription.subscribe('newHeads', [], (block) => {
    console.log('New block:', block);
  });
  
  // Subscribe to contract events (the log filter is the first param).
  const eventSub = await subscription.subscribe('logs', [{
    address: '0x...',
    topics: ['0x...']
  }], (log) => {
    console.log('Contract event:', log);
  });
  
  // Later: await subscription.unsubscribe(blockSub); subscription.disconnect();
}
```

### 6. Post-Quantum Cryptography

```javascript
import { loadWasm } from '@ncog/necjs';

async function mlkemExample() {
  // loadWasm() resolves to an MlKem INSTANCE (ML-KEM-1024, key-exchange + AEAD only).
  const mlkem = await loadWasm();
  
  // Generate a keypair -> { pubKey, privKey }
  const { pubKey, privKey } = await mlkem.keyGen();
  
  // Asymmetric encrypt -> { encryptedData, version }
  const { encryptedData, version } = await mlkem.encrypt(pubKey, 'hello, post-quantum world');
  
  // Asymmetric decrypt -> original plaintext string
  const plaintext = await mlkem.decrypt(privKey, encryptedData, version);
  
  console.log('Decrypted message:', plaintext);
}
```

> **ML-KEM is KEM-only** (key exchange + symmetric AEAD via `symEncrypt`/`symDecrypt`). Transaction **signing** is a separate scheme (ML-DSA-87) — use `signTransactionMLDSA87` from the tx-signer module, or the higher-level `Wallet`/`Signer` flow.

### 7. React Integration

```javascript
import React, { useEffect, useState } from 'react';
import { loadWasm, Provider, Wallet } from '@ncog/necjs';

function WalletComponent() {
  const [balance, setBalance] = useState(null);
  const [address, setAddress] = useState(null);
  
  useEffect(() => {
    async function initWallet() {
      await loadWasm();
      const wallet = await Wallet.create('0x...');
      const provider = new Provider('https://chain-api-test.ncog.com/rpc');
      
      setAddress(wallet.address);
      const bal = await provider.getBalance(wallet.address);
      setBalance(bal);
    }
    
    initWallet();
  }, []);
  
  return (
    <div>
      <p>Address: {address}</p>
      <p>Balance: {balance}</p>
    </div>
  );
}
```

### 8. Decentralized Database (DDB)

#### Read a live contract in four lines, no key needed

There is a demo data contract on the public testnet you can query right now. It is a two-table supply
schema (`customers`, `orders`) with a read procedure that does a JOIN + GROUP BY **inside the chain's
own database** — the aggregate is computed by the node, not by your client.

```javascript
import { Provider, Ddb } from '@ncog/necjs';

const ddb = new Ddb(new Provider('https://chain-api-test.ncog.com/rpc'));
const DEMO = '0xdec0de0000000000000000000000000000002570';

// The identifier split is the one thing to get right, and the SDK derives it for you:
//   ddb_getSchema takes the CONTRACT ADDRESS;
//   every read takes the DB NAME -- "c_" + the address, lowercase, without 0x.
console.log(await ddb.getSchema(DEMO));                                   // address
const db = Ddb.deriveDbName(DEMO);                                        // -> c_dec0de...2570
console.log(await ddb.select(db, 'customers', { limit: 5 }));             // db name
console.log(await ddb.callReadProcedure(db, 'revenue_by_region', ['0'])); // db name
```

`revenue_by_region` takes **one** argument, `p_min_amount` — call it with no arguments and the node
refuses with `takes 1 argument(s), got 0`. `ddb_getSchema` is how you find that out for any contract:
every procedure reports its parameter names and types. With `'0'` it answers three rows. The numbers
below are a snapshot and **yours will be larger** — the contract is written to continuously, so running
the call twice a minute apart returns two different answers. That is the point of the demo:

```json
[{"region_name":"AMER","order_count":2472,"revenue":"51187945.00"},
 {"region_name":"APAC","order_count":4944,"revenue":"102367593.75"},
 {"region_name":"EMEA","order_count":4943,"revenue":"102318640.75"}]
```

Same thing with no SDK at all:

```bash
curl -s -X POST https://chain-api-test.ncog.com/rpc -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"ddb_callReadProcedure",
       "params":["c_dec0de0000000000000000000000000000002570","revenue_by_region",["0"]]}'
```

**A filter goes in `filters`, and the spelling matters.** Write it `where`, as most SQL-shaped APIs
do, and a node running `v1.0.2-rc.5` or earlier **drops it without a word**: you get HTTP 200 and
unfiltered rows. Asking the demo contract for EMEA that way returns Pacific Freight, which is APAC.
Later nodes refuse an unrecognised option by name instead. Either way the correct form is

```javascript
await ddb.select(db, 'customers', { filters: [{ column: 'region', op: '=', value: 'EMEA' }] });
```

#### Writing

```javascript
import { Provider, Ddb } from '@ncog/necjs';

async function ddbExample(privateKeyHex, contractDefinition, contractAddress) {
  const provider = new Provider('https://chain-api-test.ncog.com/rpc');
  const ddb = new Ddb(provider);
  
  // Writes are signed CLIENT-SIDE with your ML-DSA-87 key and flow through the
  // endorsement quorum; each *Signed method returns an endorsement requestId.
  const requestId = await ddb.createSchemaSigned(privateKeyHex, 'users', contractDefinition);
  await ddb.waitForEndorsement(requestId);
  
  // Reads hit the node's Postgres directly (no consensus). Use the derived db_name.
  const dbName = Ddb.deriveDbName(contractAddress);
  const rows = await ddb.select(dbName, 'accounts', { limit: 50 });
  console.log(rows);
}
```

See the [DDB Function Reference](docs/DDB_FUNCTION_REFERENCE.md) for the full `Ddb` API (signed
writes, role management, procedure calls, reads, and status/introspection), and
[QUICKSTART.md](QUICKSTART.md) for the write path end to end: faucet, submit, and the poll loop that
tells `applied` apart from `skipped`.

---

## API Reference

### Core Classes

#### Provider
- **Constructor**: `new Provider(url)`
- **Methods**: `getBalance()`, `getBlockNumber()`, `sendRawTransaction()`, `getBlockByNumber()`, `getTransactionReceipt()`, `getLogs()`, `newFilter()`, `getFilterChanges()`, `watchLogs()`, etc.
- **Typed getters**: `Block`, `TransactionResponse`, `TransactionReceipt`, `Log` result shapes

#### Wallet & Signer
- **Wallet static methods**: `create(privateKey)` → `Wallet`, `connect(privateKey, providerUrl?)` → `{ signer, provider, address }`
- **Wallet instance**: `connect(provider)` → `Signer`; properties `address`, `privateKey`
- **Signer methods**: `sendTransaction(txParams)` → tx hash, `decode(rawSigned)`, `getAddress()`

#### Contract
- **Constructor**: `new Contract(address, abi, provider, signer?)`
- **Methods**: Dynamic methods based on ABI (`contract.methods.foo(...args).call()/.send(opts)`)
- **Static**: `Contract.deploy({ abi, bytecode, provider, deployer, constructorArgs?, options? })`
- **Events**: `events.EventName()`

#### ContractFactory
- **Constructor**: `new ContractFactory(abi, bytecode, provider, signer?)`
- **Methods**: `deploy(constructorArgs?, options?)` → `Contract`, `attach(address)` → `Contract`

#### ExtensionSigner
- **Constructor**: `new ExtensionSigner(injectedProvider, provider)`
- **Methods**: `getAddress()`, `sendTransaction(tx)`, `on(event, listener)`

#### Subscription
- **Constructor**: `new Subscription(wsUrl)`
- **Methods**: `connect()`, `subscribe(type, params, callback)`, `unsubscribe(id)`, `on(event, handler)`, `off(event, handler)`, `disconnect()`

### Utility Functions

- `hexToDecimalString(hex)`: Convert hex to decimal
- `decimalToHex(value)`: Convert decimal to hex
- `etherToWeiHex(value)`: Convert Ether to Wei
- `formatUnits(value, decimals)`: Format with decimals
- `isValidAddress(address)`: Validate address format
- `serializeForRpc(payload)`: Prepare RPC payload
- `normalizeResponse(resp)`: Normalize RPC response

### MLKEM Functions (KEM-only; call on the instance returned by `loadWasm()`)

- `loadWasm()`: Load the ML-KEM WebAssembly module; resolves to an `MlKem` instance (`m`).
- `m.keyGen()`: Generate an ML-KEM-1024 keypair `{ pubKey, privKey }`.
- `m.encrypt(pubKey, message)`: Asymmetric encrypt → `{ encryptedData, version }`.
- `m.decrypt(privKey, encryptedData, version)`: Asymmetric decrypt → plaintext string.
- `m.symEncrypt(ssKey, message)`: Symmetric (shared-secret) encrypt → `{ encryptedData, version }`.
- `m.symDecrypt(ssKey, encryptedData, version)`: Symmetric decrypt → plaintext string.

> There are **no** signing methods on `MlKem` (KEM-only). For transaction signing use the tx-signer module.

### Transaction Signing (ML-DSA-87, SigVersion-v2)

- `signTransactionMLDSA87(txParams, privateKeyHex, options?)`: Sign a tx (SigVersion-v2; `txParams.chainId` is mandatory) → `SignedTx`.
- `privateKeyToAddress(privateKeyHex)`: Derive the account address from an ML-DSA-87 private key.
- `publicKeyToAddress(publicKey)`: Derive the account address from a raw ML-DSA-87 public key.
- `decodeRLPTransaction(rawHex)`: Decode a raw signed v2 tx back into its fields.

---

### Performance Optimization

1. **WebAssembly Loading**: Load WASM once and reuse
2. **Provider Connections**: Reuse provider instances
3. **Contract Instances**: Cache contract instances
4. **Subscription Management**: Properly unsubscribe from events

### Security Considerations

1. **Private Key Management**: Never expose private keys in client-side code
2. **RPC Endpoint Security**: Use HTTPS/WSS for production
3. **Input Validation**: Validate all user inputs
4. **Error Handling**: Don't expose sensitive information in errors

---

## Support & Community

### Getting Help

- **GitHub Issues**: [Report bugs and request features](https://github.com/Ncog-Earth-Chain/nec-node-sdk/issues)
- **Documentation**: Check the [docs/](docs/) directory for detailed guides
- **Examples**: See use cases above for common patterns

### Resources

- **NCOG Earth Chain Website**: [https://ncog.com](https://ncog.com)
- **GitHub Repository**: [https://github.com/Ncog-Earth-Chain/nec-node-sdk](https://github.com/Ncog-Earth-Chain/nec-node-sdk)
- **npm Package**: [https://www.npmjs.com/package/@ncog/necjs](https://www.npmjs.com/package/@ncog/necjs)

### Contributing

We welcome contributions! Please see the development guide above for details on how to contribute to the project.

---

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

---

**NECJS SDK** - Building the future of decentralized applications with post-quantum security.