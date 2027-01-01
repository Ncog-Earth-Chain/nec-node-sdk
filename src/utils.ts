// src/utils.ts
import { sha3_512, keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';

// Ensure BigInt is available (polyfill check)
if (typeof BigInt === 'undefined') {
  throw new Error('BigInt is not supported in this environment. Please use a polyfill or upgrade your JavaScript engine.');
}

// Check for BigInt ** operator support
let BIGINT_EXPONENTIATION_SUPPORTED = true;
try {
  BigInt(2) ** BigInt(3);
} catch (error) {
  BIGINT_EXPONENTIATION_SUPPORTED = false;
}

// Generic base for decimal handling
const TEN = BigInt(10);
// Default number of decimals (e.g., for Ether or NEC token)
export const DEFAULT_DECIMALS = 18;
// NEC token decimals (replace if different)
export const NEC_DECIMALS = 18;

// Safe BigInt exponentiation function to handle browser compatibility issues
function safeBigIntPow(base: bigint, exponent: bigint): bigint {
  if (BIGINT_EXPONENTIATION_SUPPORTED) {
    try {
      return base ** exponent;
    } catch (error) {
      // Fall through to manual implementation
    }
  }

  // Manual implementation for browsers that don't support BigInt ** operator
  if (exponent === BigInt(0)) return BigInt(1);
  if (exponent === BigInt(1)) return base;
  if (exponent < BigInt(0)) {
    throw new Error('Negative exponents not supported for BigInt');
  }

  let result = BigInt(1);
  let currentBase = base;
  let currentExponent = exponent;

  while (currentExponent > BigInt(0)) {
    if (currentExponent % BigInt(2) === BigInt(1)) {
      result = result * currentBase;
    }
    currentBase = currentBase * currentBase;
    currentExponent = currentExponent / BigInt(2);
  }

  return result;
}

// BigInt factor for converting whole units ↔ base units
export const WEI_FACTOR = safeBigIntPow(TEN, BigInt(18));

/**
 * Convert a hex string to a decimal (string or number).
 * Assumes input is already in base units.
 */
export function hexToDecimalString(hex: string): string | number {
  if (typeof hex !== 'string') {
    throw new TypeError(`hexToDecimalString: expected a string, got ${typeof hex}`);
  }
  const raw = hex.trim().toLowerCase();
  if (raw === '0x') return 0;
  const normalized = raw.startsWith('0x') ? raw : `0x${raw}`;
  if (!/^0x[0-9a-f]+$/.test(normalized)) {
    throw new Error(`hexToDecimalString: invalid hex string "${hex}"`);
  }
  if (normalized === '0x0') return 0; // handle zero case
  const asDec = BigInt(normalized).toString(10);
  // THIS NARROWS AN EXACT VALUE TO A float64, AND DOES SO UNCONDITIONALLY.
  //
  // `asDec` is already the exact decimal string. The ternary that used to stand here read
  // `isNaN(Number(asDec)) ? asDec : Number(asDec)`, which looks like a safety valve and is not one:
  // `Number()` of a string of decimal digits is never NaN, so the `asDec` branch was unreachable and
  // the exact value was always discarded. Kept as the DEFAULT anyway, because changing it would
  // change the return type of every provider method for every consumer of a published package --
  // that is a deliberate, owner-owned decision (docs/operations/OWNER_TASKS_NOW.md section 4c), not
  // something to slip into a patch release.
  //
  // Above 2^53 the result is wrong: 1 NEC + 1 wei comes back as 1000000000000000000, and
  // 80,000,000 NEC comes back as 8e+25, which is not a value any RPC will accept back. 1 NEC is
  // 1e18 wei, so this reaches essentially every real balance. USE hexToExactDecimalString, or a
  // Provider constructed with `{ exactNumbers: true }`, or Provider#getBalanceWei, whenever the
  // number is money rather than a block height or a nonce.
  return Number(asDec);
}

/**
 * Convert a hex QUANTITY to its exact decimal string. Never narrows to a float64, so it is safe for
 * wei values. Returns a string always -- including `'0'` for `'0x'` and `'0x0'`, where
 * `hexToDecimalString` returns the number `0`.
 *
 * This is the precision-preserving twin of `hexToDecimalString`. Prefer it on any money path.
 */
export function hexToExactDecimalString(hex: string): string {
  if (typeof hex !== 'string') {
    throw new TypeError(`hexToExactDecimalString: expected a string, got ${typeof hex}`);
  }
  const raw = hex.trim().toLowerCase();
  if (raw === '0x') return '0';
  const normalized = raw.startsWith('0x') ? raw : `0x${raw}`;
  if (!/^0x[0-9a-f]+$/.test(normalized)) {
    throw new Error(`hexToExactDecimalString: invalid hex string "${hex}"`);
  }
  return BigInt(normalized).toString(10);
}

/**
 * The response fields an NCOG node declares as BYTES, by JSON name: `hexutil.Bytes` (and `types.Bloom`) in the
 * node's RPC types. They are returned exactly as served. Every other short hex field is a quantity and becomes a
 * decimal string.
 *
 * On the wire the two look the same: the calldata 0x01 and the number 1 are both hex. Only the name tells them
 * apart, so a byte field a node adds later belongs in this list. None of these names is used for a quantity.
 */
const BYTE_FIELDS: ReadonlySet<string> = new Set([
  // transactions, receipts, blocks, logs, traces, queued Timelock operations
  'input', 'data', 'raw', 'signature', 'pubKey', 'publicKey', 'extraData', 'logsBloom', 'root',
  'init', 'code', 'output', 'selector',
  // DDB: signed envelopes, receipts, provider records and claims, quotes, previews, the state accumulator
  'callerPubKey', 'callerSig', 'groupDurableReceiptRlp', 'record', 'claim', 'calldata',
  'payload', 'prior', 'post', 'priorPostStateHash', 'postStateHash', 'encoded', 'acc', 'sum', 'lanes',
]);

/** More hex digits than a uint256 holds: bytes, whatever the field is called. */
const MAX_QUANTITY_DIGITS = 64;

/**
 * One 0x-prefixed string field of a JSON-RPC response: a quantity becomes an exact decimal string, anything else
 * is returned as it came. "Anything else" is a byte field (BYTE_FIELDS), a value too long to be a quantity, and
 * text that only starts like hex.
 */
export function normalizeHexField(key: string, hex: string): string {
  if (BYTE_FIELDS.has(key) || hex.length > 2 + MAX_QUANTITY_DIGITS) return hex;
  if (hex === '0x') return '0';
  if (!/^0x[0-9a-fA-F]+$/.test(hex)) return hex;
  return BigInt(hex).toString(10);
}

/** Methods whose whole result is one byte string or an opaque id, never a quantity. */
const BYTES_RESULT_METHODS: ReadonlySet<string> = new Set([
  'eth_call', 'eth_getCode', 'eth_getStorageAt', 'eth_sign', 'personal_sign',
  'eth_getRawTransactionByHash', 'eth_getRawTransactionByBlockHashAndIndex',
  'eth_getRawTransactionByBlockNumberAndIndex', 'ddb_previewDigestRotation',
  // A filter id is a random 128-bit handle. As a number it loses its low digits, and the node no longer knows it.
  'eth_newFilter', 'eth_newBlockFilter', 'eth_newPendingTransactionFilter',
]);

/**
 * Methods that answer with a contract's own rows or definition. The keys are the contract's column names and the
 * values are its data, so nothing in there is a JSON-RPC quantity: the node renders integers as JSON numbers, a
 * bytea column as 0x-hex and text as text.
 */
const ROW_METHODS: ReadonlySet<string> = new Set([
  'ddb_select', 'ddb_query', 'ddb_signedSelect', 'ddb_callReadProcedure', 'ddb_signedCallReadProcedure',
  'ddb_tokenSelect', 'ddb_tokenCallReadProcedure', 'ddb_getSchema', 'ddb_exportContract',
]);

/**
 * Serialize a decimal (number, numeric-string, or bigint) to hex-with-0x.
 * Assumes input is already in base units.
 */
export function decimalToHex(value: number | string | bigint): string {

  if (!value) return '' as any; // handle null/undefined gracefully

  if (value?.toString()?.startsWith('0x')) {
    return value as string; // already hex  
  }
  return '0x' + BigInt(value).toString(16);
}

/**
 * Generic: parse whole- or fractional-unit amount into base-unit hex.
 * Accepts number|string|bigint, handles fractional up to `decimals`.
 */
export function parseUnits(
  value: number | string | bigint,
  decimals: number = DEFAULT_DECIMALS
): string {
  let str: string;
  if (typeof value === 'number') {
    str = value.toFixed(decimals);
  } else {
    str = value.toString();
  }

  if (str?.startsWith('0x')) {
    return str; // already hex
  }

  const [wholePart, fracPart = ''] = str.split('.');
  if (!/^\d+$/.test(wholePart) || !/^\d*$/.test(fracPart)) {
    throw new Error(`parseUnits: invalid numeric value "${value}"`);
  }
  if (fracPart.length > decimals) {
    throw new Error(
      `parseUnits: too many decimal places (max ${decimals}) in "${value}"`
    );
  }

  const factor = decimals === DEFAULT_DECIMALS ? WEI_FACTOR : safeBigIntPow(TEN, BigInt(Number(decimals)));
  const whole = BigInt(wholePart) * factor;
  const frac = BigInt(fracPart.padEnd(decimals, '0'));
  const combined = whole + frac;

  return '0x' + combined.toString(16);
}

/**
 * Convert an Ether value (number|string|bigint), including fractional,
 * → Wei → hex-with-0x.
 */
export function etherToWeiHex(value: number | string | bigint): string {
  return parseUnits(value, DEFAULT_DECIMALS);
}

/**
 * Convert a Wei-hex (or bigint or numeric string) into an Ether decimal string.
 */
export function hexToEther(
  value: string | number | bigint
): string {
  return formatUnits(value, DEFAULT_DECIMALS);
}

/**
 * Generic: format a base-unit amount (hex, number, or bigint)
 * into a human-readable decimal string.
 */
export function formatUnits(
  value: string | number | bigint,
  decimals: number = DEFAULT_DECIMALS
): string {
  const big =
    typeof value === 'string' && value.startsWith('0x')
      ? BigInt(value)
      : BigInt(value);
  const factor = decimals === DEFAULT_DECIMALS ? WEI_FACTOR : safeBigIntPow(TEN, BigInt(Number(decimals)));
  const integer = big / factor;
  const fraction = big % factor;

  let fracStr = fraction
    .toString()
    .padStart(decimals, '0')
    .replace(/0+$/, '');

  return fracStr ? `${integer.toString()}.${fracStr}` : integer.toString();
}

/**
 * Convert a NEC base-unit amount (hex, number, or bigint) into a NEC decimal string.
 */
export function hexToNec(
  value: string | number | bigint
): string {
  return formatUnits(value, NEC_DECIMALS);
}

/**
 * Convert a whole-NEC amount (number|string|bigint) into base-unit hex.
 */
export function necToHex(
  value: number | string | bigint
): string {
  return parseUnits(value, NEC_DECIMALS);
}

/**
 * Convert a Wei (number, bigint, or hex string) directly into a NEC decimal string.
 * Useful when NEC is pegged 1:1 with Ether base units.
 */
export function weiToNec(
  value: string | number | bigint
): string {
  return formatUnits(value, NEC_DECIMALS);
}

/**
 * Walk and serialize all fields in TxParams for JSON-RPC.
 */
export function serializeForRpc(
  payload: Record<string, any>
): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, val] of Object.entries(payload)) {
    if (typeof val === 'number' || (/^([0-9]*\.?[0-9]+)$/.test(val as string))) {
      if (key === 'value') {
        out[key] = etherToWeiHex(val);
      } else if (
        key.toLowerCase().includes('amount') ||
        key.toLowerCase().includes('balance')
      ) {
        out[key] = parseUnits(val);
      } else {
        out[key] = decimalToHex(val);
      }
    } else {
      out[key] = val;
    }
  }
  return out;
}

/** Options for {@link normalizeResponse}. */
export interface NormalizeOptions {
  /**
   * Render a top-level hex QUANTITY as its exact decimal string instead of narrowing it to a
   * float64. Off by default, so the default return shape is unchanged for every existing caller.
   *
   * Object FIELDS are exact either way -- they go through `normalizeHexField`, which has always
   * returned `BigInt(hex).toString(10)`. It is only the top-level quantity (what `eth_getBalance`,
   * `eth_blockNumber` and `eth_gasPrice` answer with) that this option affects.
   */
  exact?: boolean;
  /**
   * The JSON-RPC method that produced `resp`. `Provider` always sets it. It settles what the value alone cannot:
   * a result that is one byte string (`eth_getCode`) and a result made of a contract's own rows (`ddb_select`)
   * are returned as served. Without it a short top-level hex string is read as a quantity.
   */
  method?: string;
}

/**
 * Walk and normalize JSON-RPC response (hex → decimal string or number).
 *
 * Bytes are never converted: see {@link normalizeHexField} for object fields and {@link NormalizeOptions.method}
 * for results only the method can classify.
 *
 * With `{ exact: true }` a top-level hex quantity becomes its exact decimal string; by default it
 * becomes a JavaScript number and loses precision above 2^53. See `hexToDecimalString`.
 */
export function normalizeResponse(
  resp: Record<string, any> | any,
  opts?: NormalizeOptions
): Record<string, any> | any {
  // A JSON-RPC `result: null` is the node saying "this does not exist / not yet". It is NOT an
  // empty object, and returning {} for it is how a thing that is absent became a thing that is
  // present but empty.
  //
  // What that cost, measured against the live endpoint before this was changed:
  //   POST https://chain-api-test.ncog.com/rpc eth_getTransactionReceipt(<unknown hash>)
  //     -> {"jsonrpc":"2.0","id":1,"result":null}
  // provider.ts carries a comment explaining that it deliberately passes a legitimate falsy
  // `result` through -- "false from eth_syncing / net_listening, 0, "", null" -- and then handed
  // that null to this function, which turned it into {} one call later. So every method declared
  // `| null` (getBlockByNumber, getBlockByHash, getTransactionByHash, getTransactionReceipt) could
  // never actually return null, and {} is truthy. The SDK's OWN example, examples/send-transaction.ts
  // `waitForReceipt`, is `if (receipt) return receipt` -- it returned an empty receipt on the first
  // poll instead of waiting for the transaction to be mined.
  //
  // It also made this function inconsistent with itself. Measured on the pre-fix code:
  //     normalizeResponse(null)            -> {}            <- wrong
  //     normalizeResponse({ a: null })     -> { a: null }   <- right, null already survived here
  //     normalizeResponse([null, '0x1'])   -> [{}, '0x1']   <- wrong, because typeof null is
  //                                                            'object', so the array branch sends
  //                                                            it back through this function
  // Returning null fixes the top-level case and the array case together, and leaves the object
  // case -- which was already correct -- untouched.
  if (resp === null) return null;
  if (typeof resp === 'boolean') return resp;
  const method = opts?.method;
  if (method !== undefined) {
    if (ROW_METHODS.has(method)) return resp;
    if (BYTES_RESULT_METHODS.has(method) && typeof resp === 'string') return resp;
    if (method === 'ddb_selectVersioned' && typeof resp === 'object' && !Array.isArray(resp)) {
      // Rows and their column list as served; the two versions beside them are quantities.
      const { rows, columns, ...versions } = resp;
      return {
        ...normalizeResponse(versions, { exact: opts?.exact }),
        ...(rows === undefined ? {} : { rows }),
        ...(columns === undefined ? {} : { columns }),
      };
    }
  }
  if (typeof resp === 'string') {
    // Addresses, hashes and long data pass through unchanged.
    if (/^0x[a-fA-F0-9]{40,}$/.test(resp)) return resp;
    // A hex QUANTITY becomes a decimal string.
    if (/^0x[0-9a-fA-F]+$/.test(resp)) {
      return opts?.exact ? hexToExactDecimalString(resp) : hexToDecimalString(resp);
    }
    // Anything else is a plain string and is returned as it came.
    //
    // This branch used to fall through to hexToDecimalString, which THROWS on a non-hex string -- so
    // every JSON-RPC method whose result is text crashed the provider instead of returning. That
    // includes `web3_clientVersion`, which is the first call a new integrator makes to check they are
    // talking to the right chain, and `net_version`. Found by running the quickstart against the live
    // endpoint with a clean install of the published package rather than writing it from memory:
    //   Error: hexToDecimalString: invalid hex string "ncogearthchain/v1.0.2-rc.5-.../go1.26.8"
    return resp;
  }
  if (Array.isArray(resp)) {
    return resp.map((v) =>
      typeof v === 'object' ? normalizeResponse(v, opts) : v
    );
  }

  const out: Record<string, any> = {};
  for (const [key, val] of Object.entries(resp)) {
    if (typeof val === 'string' && val.startsWith('0x')) {
      if (
        /^0x[0-9a-fA-F]{64}$/.test(val) || // 32-byte hash
        /^0x[0-9a-fA-F]{40}$/.test(val)  // 20-byte address
      ) {
        out[key] = val;
      } else {
        out[key] = normalizeHexField(key, val);
      }
    } else if (Array.isArray(val)) {
      out[key] = val.map((v) =>
        typeof v === 'object' ? normalizeResponse(v, opts) : v
      );
    } else if (val && typeof val === 'object') {
      out[key] = normalizeResponse(val, opts);
    } else {
      out[key] = val;
    }
  }
  return out;
}

/**
 * {@link normalizeResponse} with exact quantities: a top-level hex quantity becomes its exact
 * decimal string rather than a float64. Use this when decoding a response by hand on a money path.
 */
export function normalizeResponseExact(
  resp: Record<string, any> | any
): Record<string, any> | any {
  return normalizeResponse(resp, { exact: true });
}

/**
 * Checks if a string is a valid Ethereum/EVM address.
 */
export function isValidAddress(address: string): boolean {
  return (
    typeof address === 'string' &&
    address.startsWith('0x') &&
    address.length === 42 &&
    /^[0-9a-fA-F]{40}$/.test(address.slice(2))
  );
}

/**
 * Convert a decimal Ether value (number|string|bigint) to a Wei value as a string (base 10, not hex).
 * E.g., 1.23 -> '1230000000000000000'
 */
export function decimalToWei(
  value: number | string | bigint,
  decimals: number = DEFAULT_DECIMALS
): string {
  // Use parseUnits to get the hex, then convert to BigInt and return as string
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint') {
    const str = value.toString();
    const hex = parseUnits(str, decimals); // returns hex string
    return BigInt(hex).toString(10);
  }
  throw new Error('decimalToWei: invalid value');
}

/**
 * Extract a Kyber public key (ek) from a secret key (dk) hex string.
 * If input already appears to be a public key (800/1184/1568 bytes), it is returned as-is.
 * Returns a lowercase hex string without 0x prefix.
 */
export function kyberPrivateKeyToEncryptedPublicKeyAddress(skHex: string): string {
  if (!skHex || !skHex.trim()) {
    throw new Error('Kyber key is required');
  }

  const hex = skHex.startsWith('0x') ? skHex.slice(2) : skHex;
  const bytes = hexToUint8Array(hex);
  const len = bytes.length;

  // Already a public key? Return as hex
  if (len === 800 || len === 1184 || len === 1568) {
    return toHexString(bytes);
  }

  // Map secret key lengths to parameter k
  const kByLen: Record<number, number> = { 1632: 2, 2400: 3, 3168: 4 };
  const k = kByLen[len];
  if (!k) {
    throw new Error(`Unsupported Kyber secret key length: ${len}`);
  }

  const ekOffset = 384 * k;      // byte offset where ek starts
  const ekLen = 384 * k + 32;    // length of ek
  const ek = bytes.slice(ekOffset, ekOffset + ekLen);
  return toHexString(ek);
}

/**
 * @deprecated Removed from the public API in v2 and NOT interoperable with the node. This derives an
 * address from an ML-KEM (Kyber) ENCAPSULATION key via a scheme (sha3_512 of a hex string) the chain
 * never uses — the node's account address is keccak256(rawMLDSApubkeyBytes)[12:] (see
 * tx-signer.publicKeyToAddress / privateKeyToAddress). A Kyber key is an encryption key, not an account
 * key. Do not use for any on-chain identity.
 */
export function kyberPrivateKeyToPublicKeyAddress(skHex: string): string {
  const ek = kyberPrivateKeyToEncryptedPublicKeyAddress(skHex);
  return generateAccountAddress(ek);
}

function generateWalletAddress(publicKey: string): string {
  const uint8PublicKey = hexToUint8Array(publicKey);
  const hash = keccak_256(uint8PublicKey);
  const addrBuf = hash.slice(12);
  return '0x' + bytesToHex(addrBuf);
}

export function mldsaPublicKeyToAddress(publicKey: string): string {
  return generateWalletAddress(publicKey);
}

/**
 * @deprecated NOT interoperable with the node. This signs the RAW message bytes (no EIP-191 prefix, no
 * keccak), so the resulting signature will NOT verify via the node's personal_verifyMessage. Use
 * signPersonalMessageMLDSA (and verifyPersonalMessageMLDSA) when the signature must be checkable on-chain
 * or by the node. Dropped from the public index exports in v2; retained here only for backward source use.
 *
 * Sign a message using MLDSA with a private key.
 * @param message - The message to sign
 * @param privateKey - The private key to sign with (hex string)
 * @param algorithm - The MLDSA algorithm to use ('ml_dsa44', 'ml_dsa65', or 'ml_dsa87')
 * @returns Promise<string> - The signature as a hex string
 */
export async function signMessageMLDSA(
  message: string,
  privateKey: string,
  algorithm: 'ml_dsa44' | 'ml_dsa65' | 'ml_dsa87' = 'ml_dsa87'
): Promise<string> {
  try {
    // Import the noble-post-quantum library
    // @ts-ignore - noble-post-quantum.js is a bundled JS file without TypeScript declarations
    const noblePQ = await import('./noble-post-quantum.js') as any;
    const algorithms = noblePQ.default || noblePQ;

    // Get the MLDSA algorithm
    const mldsa = algorithms[algorithm];
    if (!mldsa) {
      throw new Error(`Unsupported MLDSA algorithm: ${algorithm}`);
    }

    // Convert hex private key to Uint8Array
    const privateKeyBytes = hexToUint8Array(privateKey);

    // Convert message to Uint8Array
    const messageBytes = new TextEncoder().encode(message);

    // Sign the message
    const signature = mldsa.sign(privateKeyBytes, messageBytes);

    // Convert signature to hex string
    return toHexString(signature);
  } catch (error) {
    console.error('Error signing message with MLDSA:', error);
    throw error;
  }
}

/**
 * @deprecated Counterpart to the deprecated signMessageMLDSA — verifies a RAW-bytes signature (no
 * EIP-191 prefix) and is therefore NOT interoperable with node personal_sign output. Use
 * verifyPersonalMessageMLDSA instead. Dropped from the public index exports in v2.
 *
 * Verify an MLDSA signature against a message and public key.
 * @param message - The original message that was signed
 * @param signature - The MLDSA signature (hex string)
 * @param publicKey - The public key to verify against (hex string)
 * @param algorithm - The MLDSA algorithm to use ('ml_dsa44', 'ml_dsa65', or 'ml_dsa87')
 * @returns Promise<boolean> - True if signature is valid, false otherwise
 */
export async function verifyMLDSASignature(
  message: string,
  signature: string,
  publicKey: string,
  algorithm: 'ml_dsa44' | 'ml_dsa65' | 'ml_dsa87' = 'ml_dsa87'
): Promise<boolean> {
  try {
    // Import the noble-post-quantum library
    // @ts-ignore - noble-post-quantum.js is a bundled JS file without TypeScript declarations
    const noblePQ = await import('./noble-post-quantum.js') as any;
    const algorithms = noblePQ.default || noblePQ;

    // Get the MLDSA algorithm
    const mldsa = algorithms[algorithm];
    if (!mldsa) {
      throw new Error(`Unsupported MLDSA algorithm: ${algorithm}`);
    }

    // Convert hex strings to Uint8Arrays
    const publicKeyBytes = hexToUint8Array(publicKey);
    const signatureBytes = hexToUint8Array(signature);
    const messageBytes = new TextEncoder().encode(message);

    // Verify the signature
    return mldsa.verify(publicKeyBytes, messageBytes, signatureBytes);
  } catch (error) {
    console.error('Error verifying MLDSA signature:', error);
    return false;
  }
}

// ---------------------------------------------------------------------------
// EIP-191 personal-message signing — interoperable with the node's personal_sign /
// personal_verifyMessage. The node verifies over accounts.TextHash(data):
//   keccak256("\x19Ethereum Signed Message:\n" + len(dataBytes) + dataBytes)
// NOTE: signMessageMLDSA / verifyMLDSASignature above sign the RAW message bytes (no prefix, no keccak)
// and are therefore NOT interoperable with the node's personal_verifyMessage — use the *Personal*
// variants below when the signature must be verifiable on-chain / by the node.
// ---------------------------------------------------------------------------

// personalTextHash resolves `message` to bytes (Uint8Array as-is, 0x-hex decoded, else utf-8) and returns
// the EIP-191 TextHash — the exact 32-byte digest the node's personal_verifyMessage checks against.
export function personalTextHash(message: string | Uint8Array): Uint8Array {
  let msg: Uint8Array;
  if (message instanceof Uint8Array) {
    msg = message;
  } else if (typeof message === 'string' && /^0x[0-9a-fA-F]*$/.test(message)) {
    msg = hexToUint8Array(message);
  } else {
    msg = new TextEncoder().encode(message);
  }
  const prefix = new TextEncoder().encode('\x19Ethereum Signed Message:\n' + msg.length);
  const buf = new Uint8Array(prefix.length + msg.length);
  buf.set(prefix, 0);
  buf.set(msg, prefix.length);
  return keccak_256(buf);
}

/**
 * Sign a personal message with ML-DSA-87 using the EIP-191 digest the node verifies against.
 * The resulting signature is verifiable via the node's personal_verifyMessage(data, sig, pubkey).
 * @param message - utf-8 string, 0x-hex, or raw bytes (matched to how the node received `data`).
 * @param privateKey - bare-hex ML-DSA private key (no 0x prefix).
 * @returns the signature as BARE hex (no 0x prefix) — pass it (and a bare-hex public key) straight to
 *   verifyPersonalMessageMLDSA. Note: this is not the 0x-prefixed convention used elsewhere in the SDK.
 */
export async function signPersonalMessageMLDSA(
  message: string | Uint8Array,
  privateKey: string,
  algorithm: 'ml_dsa44' | 'ml_dsa65' | 'ml_dsa87' = 'ml_dsa87'
): Promise<string> {
  // @ts-ignore - bundled JS without types
  const noblePQ = await import('./noble-post-quantum.js') as any;
  const mldsa = (noblePQ.default || noblePQ)[algorithm];
  if (!mldsa) throw new Error(`Unsupported MLDSA algorithm: ${algorithm}`);
  const sig = mldsa.sign(hexToUint8Array(privateKey), personalTextHash(message));
  return toHexString(sig);
}

/**
 * Verify a personal-message ML-DSA-87 signature over the EIP-191 digest (node-compatible).
 * @param signature - BARE hex signature (no 0x prefix), as returned by signPersonalMessageMLDSA.
 * @param publicKey - BARE hex raw ML-DSA-87 public key (no 0x prefix).
 * @returns true iff the signature verifies against the message + public key.
 */
export async function verifyPersonalMessageMLDSA(
  message: string | Uint8Array,
  signature: string,
  publicKey: string,
  algorithm: 'ml_dsa44' | 'ml_dsa65' | 'ml_dsa87' = 'ml_dsa87'
): Promise<boolean> {
  try {
    // @ts-ignore - bundled JS without types
    const noblePQ = await import('./noble-post-quantum.js') as any;
    const mldsa = (noblePQ.default || noblePQ)[algorithm];
    if (!mldsa) throw new Error(`Unsupported MLDSA algorithm: ${algorithm}`);
    return mldsa.verify(hexToUint8Array(publicKey), personalTextHash(message), hexToUint8Array(signature));
  } catch {
    return false;
  }
}

/**
 * Generate a new MLDSA key pair.
 * @param algorithm - The MLDSA algorithm to use ('ml_dsa44', 'ml_dsa65', or 'ml_dsa87')
 * @returns Promise<{publicKey: string, privateKey: string}> - The key pair as hex strings
 */
export async function generateMLDSAKeyPair(
  algorithm: 'ml_dsa44' | 'ml_dsa65' | 'ml_dsa87' = 'ml_dsa87'
): Promise<{ publicKey: string, privateKey: string }> {
  try {
    // Import the noble-post-quantum library
    // @ts-ignore - noble-post-quantum.js is a bundled JS file without TypeScript declarations
    const noblePQ = await import('./noble-post-quantum.js') as any;
    const algorithms = noblePQ.default || noblePQ;

    // Get the MLDSA algorithm
    const mldsa = algorithms[algorithm];
    if (!mldsa) {
      throw new Error(`Unsupported MLDSA algorithm: ${algorithm}`);
    }

    // Generate key pair
    const keyPair = mldsa.keygen();

    // Convert to hex strings
    return {
      publicKey: toHexString(keyPair.publicKey),
      privateKey: toHexString(keyPair.secretKey)
    };
  } catch (error) {
    console.error('Error generating MLDSA key pair:', error);
    throw error;
  }
}

/**
 * Derive or validate an MLDSA public key from a provided key hex.
 * - If the provided hex already looks like a public key for the given algorithm, it is returned (lowercase, no 0x).
 * - If it looks like a secret key for the given algorithm, deriving the public key is not supported by the
 *   current bundled API. In this case, an error is thrown with guidance to persist the public key at keygen time.
 *
 * Note: MLDSA secret keys (Dilithium) in this bundle do not embed the public key; reconstructing requires internal
 * primitives that are not exported. Persist the `publicKey` from `generateMLDSAKeyPair` alongside the `privateKey`.
 */
export async function mldsaPrivateKeyToPublicKey(
  keyHex: string,
  algorithm: 'ml_dsa44' | 'ml_dsa65' | 'ml_dsa87' = 'ml_dsa87'
): Promise<string> {
  if (!keyHex || !keyHex.trim()) throw new Error('mldsaPrivateKeyToPublicKey: key is required');
  const hex = keyHex.startsWith('0x') ? keyHex.slice(2) : keyHex;
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
    throw new Error('mldsaPrivateKeyToPublicKey: invalid hex');
  }

  // Known MLDSA (Dilithium) key lengths (bytes) for common modes
  const PUBLIC_KEY_LENGTHS: Record<typeof algorithm, number> = {
    ml_dsa44: 1312, // Dilithium2
    ml_dsa65: 1952, // Dilithium3
    ml_dsa87: 2592  // Dilithium5
  } as const;
  const SECRET_KEY_LENGTHS: Record<typeof algorithm, number> = {
    // Lengths reflect this bundle's encoding (TR_BYTES = 64), which differ from some specs
    ml_dsa44: 2560, // Dilithium2
    ml_dsa65: 4032, // Dilithium3
    ml_dsa87: 4896  // Dilithium5
  } as const;

  const byteLen = hex.length / 2;
  if (byteLen === PUBLIC_KEY_LENGTHS[algorithm]) {
    return hex;
  }
  if (byteLen === SECRET_KEY_LENGTHS[algorithm]) {
    // Try deriving via non-standard helper exposed by bundled implementation
    // @ts-ignore - bundled JS without types
    const noblePQ = await import('./noble-post-quantum.js') as any;
    const algorithms = noblePQ.default || noblePQ;
    const mldsa = algorithms[algorithm];
    if (!mldsa || typeof mldsa.derivePublicKey !== 'function') {
      throw new Error('mldsaPrivateKeyToPublicKey: derivation not available in bundled implementation');
    }
    const sk = hexToUint8Array(hex);
    const pkBytes = mldsa.derivePublicKey(sk);
    const pkHex = toHexString(pkBytes);
    return pkHex;
  }

  throw new Error(
    `mldsaPrivateKeyToPublicKey: unexpected key length (${byteLen} bytes) for ${algorithm}. ` +
    'Provide a valid MLDSA public key or the original keypair output.'
  );
}

function generateAccountAddress(publicKey: string): string {
  try {
    const hash = sha3_512(new TextEncoder().encode(publicKey));
    const hashHex = bytesToHex(hash);
    const accountAddress = `0x${hashHex.slice(-40)}`;
    return accountAddress;
  } catch (error) {
    console.error('Error generating account address:', error);
    return '';
  }
}

// Local helpers for hex/bytes without Node Buffer dependency
function hexToUint8Array(hexString: string): Uint8Array {
  const normalized = hexString.trim().toLowerCase();
  if (!/^[0-9a-f]*$/.test(normalized) || normalized.length % 2 !== 0) {
    throw new Error('Invalid hexadecimal string');
  }
  const result = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < normalized.length; i += 2) {
    result[i / 2] = parseInt(normalized.substr(i, 2), 16);
  }
  return result;
}

function toHexString(byteArray: Uint8Array): string {
  return Array.from(byteArray)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
