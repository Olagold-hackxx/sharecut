// Just enough CKB to show a wallet's address and balance.
const SIGHASH = "9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8";
const CHARS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function polymod(values: number[]): number {
  let c = 1;
  for (const v of values) {
    const top = c >>> 25;
    c = ((c & 0x1ffffff) << 5) ^ v;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((top >>> i) & 1) c ^= g; });
  }
  return c;
}

/** Full-format testnet address (RFC 21, bech32m) for a standard single-key lock. */
export function testnetAddress(lockArgs: string): string {
  const bytes = `00${SIGHASH}01${lockArgs.replace(/^0x/, "")}`.match(/../g)!.map((x) => parseInt(x, 16));
  const data: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) data.push((acc >> (bits -= 5)) & 31);
    acc &= (1 << bits) - 1;
  }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const hrp = [..."ckt"].map((c) => c.charCodeAt(0));
  const sum = polymod([...hrp.map((c) => c >> 5), 0, ...hrp.map((c) => c & 31), ...data, 0, 0, 0, 0, 0, 0]) ^ 0x2bc830a3;
  const check = [0, 1, 2, 3, 4, 5].map((i) => (sum >>> (5 * (5 - i))) & 31);
  return "ckt1" + [...data, ...check].map((d) => CHARS[d]).join("");
}

export async function balanceOf(lockArgs: string): Promise<bigint> {
  const key = { script: { code_hash: `0x${SIGHASH}`, hash_type: "type", args: lockArgs }, script_type: "lock" };
  const res = await fetch("/ckb-rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "get_cells_capacity", params: [key] }),
  });
  return BigInt((await res.json()).result?.capacity ?? 0);
}
