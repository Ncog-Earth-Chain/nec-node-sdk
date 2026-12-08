// exact-quantities.test.ts
//
// The opt-in exact-quantity path: hexToExactDecimalString, normalizeResponse({exact:true}),
// normalizeResponseExact, `new Provider(url, {exactNumbers:true})` and Provider#getBalanceWei.
//
// This is the non-breaking half of the fix for the money-path defect recorded in the node repo at
// docs/operations/OWNER_TASKS_NOW.md section 4c, and pinned from the other side by
// known-defect-rpc-number-precision.test.ts. The owner's recommendation there is exactly this shape:
// "add an opt-in `exact` mode to the provider now (no break), switch the default at the next major,
// and have the wallets use the exact mode immediately." Switching the DEFAULT is not done here, and
// the "default is still lossy" cases below exist to prove that -- they are the control. If someone
// later flips the default, those cases fail and this file has to be read, which is the point.
//
// Every value here is a real quantity, not a round number chosen to be easy:
//   1 NEC             1000000000000000000          exact as a float64 only by luck
//   1 NEC + 1 wei     1000000000000000001          the smallest value that exposes the defect
//   80,000,000 NEC    80000000000000000000000000   the Public allocation on chain 2570
//   2^53              9007199254740992             where float64 stops counting by ones

import {
  decimalToHex,
  hexToDecimalString,
  hexToExactDecimalString,
  normalizeResponse,
  normalizeResponseExact,
} from '../src/utils';
import { Provider } from '../src/provider';
import axios from 'axios';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const TEN = BigInt(10);
const E18 = TEN ** BigInt(18);
const ONE = BigInt(1);
const P53 = BigInt('9007199254740992'); // 2^53
const EIGHTY_M = BigInt(80000000) * E18;

const hexOf = (v: bigint) => '0x' + v.toString(16);

describe('hexToExactDecimalString', () => {
  it('keeps the single wei that hexToDecimalString drops', () => {
    const exact = E18 + ONE;
    expect(hexToExactDecimalString(hexOf(exact))).toBe('1000000000000000001');
    // The control: the default converter is still lossy, which is why the exact one exists.
    expect(String(hexToDecimalString(hexOf(exact)))).toBe('1000000000000000000');
  });

  it('returns 80,000,000 NEC as digits, not in exponential form', () => {
    expect(hexToExactDecimalString(hexOf(EIGHTY_M))).toBe('80000000000000000000000000');
    expect(String(hexToDecimalString(hexOf(EIGHTY_M)))).toBe('8e+25'); // control
  });

  it('counts by ones across 2^53, where a float64 cannot', () => {
    expect(hexToExactDecimalString(hexOf(P53))).toBe('9007199254740992');
    expect(hexToExactDecimalString(hexOf(P53 + ONE))).toBe('9007199254740993');
    // control: the default collapses these two distinct values onto one
    expect(String(hexToDecimalString(hexOf(P53)))).toBe(
      String(hexToDecimalString(hexOf(P53 + ONE))));
  });

  it('always returns a string, including for the zero forms', () => {
    expect(hexToExactDecimalString('0x')).toBe('0');
    expect(hexToExactDecimalString('0x0')).toBe('0');
    // documented difference from hexToDecimalString, which returns the NUMBER 0 for both
    expect(hexToDecimalString('0x')).toBe(0);
    expect(hexToDecimalString('0x0')).toBe(0);
  });

  it('accepts a bare hex string and is case-insensitive', () => {
    expect(hexToExactDecimalString('DE0B6B3A7640000')).toBe('1000000000000000000');
    expect(hexToExactDecimalString('0xDE0B6B3A7640000')).toBe('1000000000000000000');
  });

  it('refuses a non-hex string instead of returning something wrong', () => {
    expect(() => hexToExactDecimalString('ncogearthchain/v1.0.2')).toThrow(/invalid hex string/);
    // @ts-expect-error deliberately wrong type
    expect(() => hexToExactDecimalString(123)).toThrow(TypeError);
  });
});

describe('normalizeResponse exact mode', () => {
  it('renders a top-level quantity exactly under {exact:true}', () => {
    const exact = E18 + ONE;
    expect(normalizeResponse(hexOf(exact), { exact: true })).toBe('1000000000000000001');
    expect(normalizeResponseExact(hexOf(exact))).toBe('1000000000000000001');
  });

  it('LEAVES THE DEFAULT LOSSY -- this is the control, not an aspiration', () => {
    const exact = E18 + ONE;
    expect(String(normalizeResponse(hexOf(exact)))).toBe('1000000000000000000');
    expect(String(normalizeResponse(hexOf(exact), {}))).toBe('1000000000000000000');
    expect(String(normalizeResponse(hexOf(exact), { exact: false }))).toBe('1000000000000000000');
  });

  it('does not change addresses, hashes or text in either mode', () => {
    const addr = '0x' + 'a'.repeat(40);
    const hash = '0x' + 'b'.repeat(64);
    const text = 'ncogearthchain/v1.0.2-rc.5/go1.26.11';
    for (const opts of [undefined, { exact: true }]) {
      expect(normalizeResponse(addr, opts)).toBe(addr);
      expect(normalizeResponse(hash, opts)).toBe(hash);
      expect(normalizeResponse(text, opts)).toBe(text);
    }
  });

  it('object FIELDS were always exact, in both modes', () => {
    // normalizeHexField has always returned BigInt(hex).toString(10), so a field never lost
    // precision. Recorded here because it is the reason `exact` only affects the top level.
    const exact = E18 + ONE;
    const resp = { value: hexOf(exact), gasUsed: '0x5208' };
    expect(normalizeResponse(resp).value).toBe('1000000000000000001');
    expect(normalizeResponse(resp, { exact: true }).value).toBe('1000000000000000001');
  });

  it('threads the mode through nested objects and arrays', () => {
    const exact = EIGHTY_M;
    const nested = { outer: { inner: hexOf(exact) }, list: [{ v: hexOf(exact) }] };
    const got = normalizeResponse(nested, { exact: true });
    expect(got.outer.inner).toBe('80000000000000000000000000');
    expect(got.list[0].v).toBe('80000000000000000000000000');
  });
});

describe('Provider exactNumbers option', () => {
  const url = 'http://localhost:8545';

  beforeEach(() => {
    mockedAxios.post.mockReset();
  });

  it('send() returns an exact string when the provider opted in, and a number when it did not', async () => {
    const exact = E18 + ONE;
    mockedAxios.post.mockResolvedValue({ data: { result: hexOf(exact) } });

    const exactProvider = new Provider(url, { exactNumbers: true });
    await expect(exactProvider.send('eth_getBalance', ['0xabc'])).resolves.toBe(
      '1000000000000000001');

    // the control: same bytes on the wire, default provider, still rounded
    const defaultProvider = new Provider(url);
    await expect(defaultProvider.send('eth_getBalance', ['0xabc'])).resolves.toBe(
      1000000000000000000);
  });

  it('callRpc() honours the option too', async () => {
    mockedAxios.post.mockResolvedValue({ data: { result: hexOf(EIGHTY_M) } });
    const p = new Provider(url, { exactNumbers: true });
    await expect(p.callRpc('eth_getBalance', ['0xabc'])).resolves.toBe(
      '80000000000000000000000000');
  });

  it('an explicitly false option behaves exactly like no option at all', async () => {
    mockedAxios.post.mockResolvedValue({ data: { result: hexOf(E18 + ONE) } });
    const p = new Provider(url, { exactNumbers: false });
    await expect(p.send('eth_getBalance', ['0xabc'])).resolves.toBe(1000000000000000000);
  });
});

describe('where the rounding actually corrupts a value: decimalToHex', () => {
  // THE WIDELY-REPEATED VERSION OF THIS DEFECT IS WRONG, and the correction matters because it
  // changes which code path to be afraid of. Both OWNER_TASKS_NOW.md section 4c and this repo's
  // known-defect test say the danger is that something "stringifies the result into a transaction
  // value and writes 8e+25". It cannot: BigInt('8e+25') THROWS, so the exponential string is
  // refused, loudly, by the first thing that would consume it.
  //
  // The real hazard is the LOSSY NUMBER, not its text. decimalToHex does BigInt(value), and
  // BigInt(8e25) succeeds -- returning the float's own exact value, which is not the value anyone
  // meant. Measured here rather than argued.

  it('REFUSES the exponential string -- so that path cannot corrupt silently', () => {
    const lossy = Number(EIGHTY_M.toString());
    expect(String(lossy)).toBe('8e+25');
    expect(() => BigInt(String(lossy))).toThrow(SyntaxError);
  });

  it('SILENTLY DRIFTS by 7,247,757,312 wei when handed the lossy number', () => {
    const lossy = Number(EIGHTY_M.toString());
    const round = BigInt(decimalToHex(lossy));
    expect(round).not.toBe(EIGHTY_M);
    expect(round - EIGHTY_M).toBe(BigInt('7247757312'));
    expect(round.toString()).toBe('80000000000000007247757312');
  });

  it('is exact when handed the exact decimal string instead', () => {
    const exactStr = hexToExactDecimalString(hexOf(EIGHTY_M));
    expect(BigInt(decimalToHex(exactStr))).toBe(EIGHTY_M);
  });

  it('is exact when handed a bigint, which is what getBalanceWei returns', () => {
    expect(BigInt(decimalToHex(EIGHTY_M))).toBe(EIGHTY_M);
  });
});

describe('Provider#getBalanceWei', () => {
  const url = 'http://localhost:8545';
  const addr = '0x' + 'a'.repeat(40);

  beforeEach(() => {
    mockedAxios.post.mockReset();
  });

  it('is exact to the wei, on a DEFAULT provider -- it does not need the opt-in', async () => {
    const exact = E18 + ONE;
    mockedAxios.post.mockResolvedValue({ data: { result: hexOf(exact) } });
    const p = new Provider(url); // no options
    await expect(p.getBalanceWei(addr)).resolves.toBe(exact);
  });

  it('returns 80,000,000 NEC to the wei', async () => {
    mockedAxios.post.mockResolvedValue({ data: { result: hexOf(EIGHTY_M) } });
    const p = new Provider(url);
    await expect(p.getBalanceWei(addr)).resolves.toBe(EIGHTY_M);
  });

  it('distinguishes two balances one wei apart, which getBalance cannot', async () => {
    const a = E18 + ONE;
    const b = E18;
    mockedAxios.post.mockResolvedValueOnce({ data: { result: hexOf(a) } });
    const p = new Provider(url);
    const wa = await p.getBalanceWei(addr);
    mockedAxios.post.mockResolvedValueOnce({ data: { result: hexOf(b) } });
    const wb = await p.getBalanceWei(addr);
    expect(wa).not.toBe(wb);
    expect(wa - wb).toBe(ONE);

    // the control: getBalance collapses the same two balances onto one NEC number
    mockedAxios.post.mockResolvedValueOnce({ data: { result: hexOf(a) } });
    const na = await p.getBalance(addr);
    mockedAxios.post.mockResolvedValueOnce({ data: { result: hexOf(b) } });
    const nb = await p.getBalance(addr);
    expect(na).toBe(nb);
  });

  it('supports an affordability check that is correct at one wei', async () => {
    const balance = E18;               // exactly 1 NEC
    const cost = E18 - ONE;            // 1 NEC - 1 wei
    const fee = BigInt(2);             // 2 wei -> total exceeds the balance by 1 wei
    mockedAxios.post.mockResolvedValue({ data: { result: hexOf(balance) } });
    const p = new Provider(url);
    const wei = await p.getBalanceWei(addr);
    expect(wei < cost + fee).toBe(true); // the honest answer: cannot afford it
  });

  it('passes the block tag through', async () => {
    mockedAxios.post.mockResolvedValue({ data: { result: '0x1' } });
    const p = new Provider(url);
    await p.getBalanceWei(addr, 'pending');
    const payload = mockedAxios.post.mock.calls[0][1] as any;
    expect(payload.method).toBe('eth_getBalance');
    expect(payload.params).toEqual([addr, 'pending']);
  });

  it('reads a zero balance as 0n rather than throwing', async () => {
    mockedAxios.post.mockResolvedValue({ data: { result: '0x0' } });
    const p = new Provider(url);
    await expect(p.getBalanceWei(addr)).resolves.toBe(BigInt(0));
  });

  it('refuses an answer it cannot read exactly instead of inventing a number', async () => {
    mockedAxios.post.mockResolvedValue({ data: { result: 'not-a-quantity' } });
    const p = new Provider(url);
    await expect(p.getBalanceWei(addr)).rejects.toThrow(/cannot read exactly/);
  });
});
