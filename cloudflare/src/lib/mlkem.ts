// ML-KEM-768 (FIPS 203) + SHA-3/SHAKE (FIPS 202), pure TypeScript.
// Workers/Pages WebCrypto has no ML-KEM or SHAKE, and no new npm dependency
// is allowed, so the primitives age's MLKEM768-X25519 recipient needs live
// here. Only the operations age uses are exported: KeyGen_internal from a
// 64-byte seed (d || z), Encaps_internal, and Decaps.

const Q = 3329;
const K = 3; // ML-KEM-768 module rank
const ETA1 = 2;
const ETA2 = 2;
const DU = 10;
const DV = 4;

// ------------------------------------------------------------ Keccak-f1600

const KECCAK_RC = [
  0x0000000000000001n,
  0x0000000000008082n,
  0x800000000000808an,
  0x8000000080008000n,
  0x000000000000808bn,
  0x0000000080000001n,
  0x8000000080008081n,
  0x8000000000008009n,
  0x000000000000008an,
  0x0000000000000088n,
  0x0000000080008009n,
  0x000000008000000an,
  0x000000008000808bn,
  0x800000000000008bn,
  0x8000000000008089n,
  0x8000000000008003n,
  0x8000000000008002n,
  0x8000000000000080n,
  0x000000000000800an,
  0x800000008000000an,
  0x8000000080008081n,
  0x8000000000008080n,
  0x0000000080000001n,
  0x8000000080008008n,
];
// Rotation offsets r[x][y], lane index x + 5*y.
const KECCAK_ROT = [
  0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14,
];
const MASK64 = (1n << 64n) - 1n;

function rotl64(value: bigint, shift: number): bigint {
  if (shift === 0) return value;
  const s = BigInt(shift);
  return ((value << s) | (value >> (64n - s))) & MASK64;
}

function keccakF1600(state: bigint[]): void {
  for (let round = 0; round < 24; round++) {
    const c: bigint[] = new Array(5);
    for (let x = 0; x < 5; x++) {
      c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
      for (let y = 0; y < 5; y++) state[x + 5 * y] ^= d;
    }
    const b: bigint[] = new Array(25);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl64(state[x + 5 * y], KECCAK_ROT[x + 5 * y]);
      }
    }
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        state[x + 5 * y] =
          b[x + 5 * y] ^ (~b[((x + 1) % 5) + 5 * y] & b[((x + 2) % 5) + 5 * y] & MASK64);
      }
    }
    state[0] ^= KECCAK_RC[round];
  }
}

class KeccakSponge {
  private state: bigint[] = new Array(25).fill(0n);
  private pos = 0;

  private rate: number;
  private suffix: number;

  constructor(rate: number, suffix: number) {
    this.rate = rate;
    this.suffix = suffix;
  }

  absorb(data: Uint8Array): void {
    for (const byte of data) {
      this.state[this.pos >> 3] ^= BigInt(byte) << BigInt((this.pos & 7) * 8);
      this.pos++;
      if (this.pos === this.rate) {
        keccakF1600(this.state);
        this.pos = 0;
      }
    }
  }

  squeeze(length: number): Uint8Array {
    // pad10*1 with the domain-separation suffix in the first padding byte.
    this.state[this.pos >> 3] ^= BigInt(this.suffix) << BigInt((this.pos & 7) * 8);
    const last = this.rate - 1;
    this.state[last >> 3] ^= 0x80n << BigInt((last & 7) * 8);
    keccakF1600(this.state);
    const output = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const take = Math.min(this.rate, length - offset);
      for (let i = 0; i < take; i++) {
        output[offset + i] = Number((this.state[i >> 3] >> BigInt((i & 7) * 8)) & 0xffn);
      }
      offset += take;
      if (offset < length) keccakF1600(this.state);
    }
    return output;
  }
}

/** FIPS 202 SHA3-256. Exported for tests / the X-Wing combiner. */
export function sha3_256(data: Uint8Array): Uint8Array {
  const sponge = new KeccakSponge(136, 0x06);
  sponge.absorb(data);
  return sponge.squeeze(32);
}

function sha3_512(data: Uint8Array): Uint8Array {
  const sponge = new KeccakSponge(72, 0x06);
  sponge.absorb(data);
  return sponge.squeeze(64);
}

/** FIPS 202 SHAKE128 with the given output length in bytes. */
export function shake128(data: Uint8Array, length: number): Uint8Array {
  const sponge = new KeccakSponge(168, 0x1f);
  sponge.absorb(data);
  return sponge.squeeze(length);
}

/** FIPS 202 SHAKE256 with the given output length in bytes. */
export function shake256(data: Uint8Array, length: number): Uint8Array {
  const sponge = new KeccakSponge(136, 0x1f);
  sponge.absorb(data);
  return sponge.squeeze(length);
}

// ------------------------------------------------------------- polynomials

type Poly = Int32Array<ArrayBuffer>; // 256 coefficients, always kept in [0, Q)

function modQ(value: number): number {
  const result = value % Q;
  return result < 0 ? result + Q : result;
}

function bitReverse7(value: number): number {
  let reversed = 0;
  for (let i = 0; i < 7; i++) reversed = (reversed << 1) | ((value >> i) & 1);
  return reversed;
}

const ZETAS: number[] = Array.from({ length: 128 }, (_, i) => {
  let result = 1;
  for (let e = 0; e < bitReverse7(i); e++) result = (result * 17) % Q;
  return result;
});

/** FIPS 203 Algorithm 9 (NTT), in place. */
function ntt(f: Poly): Poly {
  let i = 1;
  for (let len = 128; len >= 2; len >>= 1) {
    for (let start = 0; start < 256; start += 2 * len) {
      const zeta = ZETAS[i++];
      for (let j = start; j < start + len; j++) {
        const t = (zeta * f[j + len]) % Q;
        f[j + len] = modQ(f[j] - t);
        f[j] = modQ(f[j] + t);
      }
    }
  }
  return f;
}

/** FIPS 203 Algorithm 10 (inverse NTT), in place. */
function nttInverse(f: Poly): Poly {
  let i = 127;
  for (let len = 2; len <= 128; len <<= 1) {
    for (let start = 0; start < 256; start += 2 * len) {
      const zeta = ZETAS[i--];
      for (let j = start; j < start + len; j++) {
        const t = f[j];
        f[j] = modQ(t + f[j + len]);
        f[j + len] = modQ(zeta * modQ(f[j + len] - t));
      }
    }
  }
  for (let j = 0; j < 256; j++) f[j] = (f[j] * 3303) % Q; // 128^-1 mod Q
  return f;
}

/** FIPS 203 Algorithm 11 (MultiplyNTTs). */
function multiplyNtts(a: Poly, b: Poly): Poly {
  const out = new Int32Array(256);
  for (let i = 0; i < 128; i++) {
    let gamma = 1;
    for (let e = 0; e < 2 * bitReverse7(i) + 1; e++) gamma = (gamma * 17) % Q;
    const a0 = a[2 * i];
    const a1 = a[2 * i + 1];
    const b0 = b[2 * i];
    const b1 = b[2 * i + 1];
    out[2 * i] = (a0 * b0 + a1 * b1 * gamma) % Q;
    out[2 * i + 1] = (a0 * b1 + a1 * b0) % Q;
  }
  return out;
}

function addPolys(a: Poly, b: Poly): Poly {
  const out = new Int32Array(256);
  for (let i = 0; i < 256; i++) out[i] = modQ(a[i] + b[i]);
  return out;
}

function subPolys(a: Poly, b: Poly): Poly {
  const out = new Int32Array(256);
  for (let i = 0; i < 256; i++) out[i] = modQ(a[i] - b[i]);
  return out;
}

// ------------------------------------------------------------ sampling

/** FIPS 203 Algorithm 7 (SampleNTT): SHAKE128(rho || j || i). */
function sampleNtt(rho: Uint8Array, i: number, j: number): Poly {
  const input = new Uint8Array(34);
  input.set(rho);
  input[32] = j;
  input[33] = i;
  const out = new Int32Array(256);
  let filled = 0;
  // Squeeze in blocks; ~1.5 bytes per accepted coefficient on average.
  for (let block = 0; filled < 256; block++) {
    const stream = shake128(input, 840 * (block + 1)).slice(840 * block);
    for (let offset = 0; offset + 3 <= stream.length && filled < 256; offset += 3) {
      const d1 = stream[offset] + 256 * (stream[offset + 1] & 0x0f);
      const d2 = (stream[offset + 1] >> 4) + 16 * stream[offset + 2];
      if (d1 < Q) out[filled++] = d1;
      if (d2 < Q && filled < 256) out[filled++] = d2;
    }
  }
  return out;
}

/** FIPS 203 Algorithms 8 + PRF: SamplePolyCBD_eta(SHAKE256(sigma || N)). */
function sampleCbd(sigma: Uint8Array, nonce: number, eta: number): Poly {
  const input = new Uint8Array(33);
  input.set(sigma);
  input[32] = nonce;
  const bytes = shake256(input, 64 * eta);
  const out = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let x = 0;
    let y = 0;
    for (let j = 0; j < eta; j++) {
      const bitX = i * 2 * eta + j;
      const bitY = i * 2 * eta + eta + j;
      x += (bytes[bitX >> 3] >> (bitX & 7)) & 1;
      y += (bytes[bitY >> 3] >> (bitY & 7)) & 1;
    }
    out[i] = modQ(x - y);
  }
  return out;
}

// ------------------------------------------------------------ encode/decode

/** FIPS 203 Algorithm 5 (ByteEncode_d). */
function byteEncode(poly: Poly, d: number): Uint8Array {
  const out = new Uint8Array(32 * d);
  for (let i = 0; i < 256; i++) {
    const value = d === 12 ? poly[i] % Q : poly[i] % (1 << d);
    for (let j = 0; j < d; j++) {
      const bit = i * d + j;
      if ((value >> j) & 1) out[bit >> 3] |= 1 << (bit & 7);
    }
  }
  return out;
}

/** FIPS 203 Algorithm 6 (ByteDecode_d). */
function byteDecode(bytes: Uint8Array, d: number): Poly {
  const out = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let value = 0;
    for (let j = 0; j < d; j++) {
      const bit = i * d + j;
      value |= ((bytes[bit >> 3] >> (bit & 7)) & 1) << j;
    }
    out[i] = d === 12 ? value % Q : value;
  }
  return out;
}

function compress(poly: Poly, d: number): Poly {
  const out = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    out[i] = Math.round((poly[i] * (1 << d)) / Q) % (1 << d);
  }
  return out;
}

function decompress(poly: Poly, d: number): Poly {
  const out = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    out[i] = Math.round((Q * poly[i]) / (1 << d)) % Q;
  }
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// ---------------------------------------------------------------- ML-KEM

function matrixA(rho: Uint8Array): Poly[][] {
  return Array.from({ length: K }, (_row, i) =>
    Array.from({ length: K }, (_col, j) => sampleNtt(rho, i, j)),
  );
}

/** FIPS 203 Algorithm 16 (ML-KEM.KeyGen_internal), seed = d (32) || z (32). */
export function mlkem768KeyGenInternal(seed: Uint8Array): { ek: Uint8Array; dk: Uint8Array } {
  const d = seed.slice(0, 32);
  const z = seed.slice(32, 64);
  const g = sha3_512(concat(d, new Uint8Array([K])));
  const rho = g.slice(0, 32);
  const sigma = g.slice(32, 64);
  const a = matrixA(rho);
  let nonce = 0;
  const sHat = Array.from({ length: K }, () => ntt(sampleCbd(sigma, nonce++, ETA1)));
  const eHat = Array.from({ length: K }, () => ntt(sampleCbd(sigma, nonce++, ETA1)));
  const tHat = Array.from({ length: K }, (_, i) => {
    let acc = eHat[i];
    for (let j = 0; j < K; j++) acc = addPolys(acc, multiplyNtts(a[i][j], sHat[j]));
    return acc;
  });
  const ek = concat(...tHat.map((poly) => byteEncode(poly, 12)), rho);
  const dk = concat(...sHat.map((poly) => byteEncode(poly, 12)), ek, sha3_256(ek), z);
  return { ek, dk };
}

/** FIPS 203 Algorithm 14 (K-PKE.Encrypt), randomness r (32 bytes). */
function kpkeEncrypt(ek: Uint8Array, message: Uint8Array, r: Uint8Array): Uint8Array {
  const tHat = Array.from({ length: K }, (_, i) =>
    byteDecode(ek.slice(i * 384, (i + 1) * 384), 12),
  );
  const rho = ek.slice(384 * K, 384 * K + 32);
  const a = matrixA(rho);
  let nonce = 0;
  const yHat = Array.from({ length: K }, () => ntt(sampleCbd(r, nonce++, ETA1)));
  const e1 = Array.from({ length: K }, () => sampleCbd(r, nonce++, ETA2));
  const e2 = sampleCbd(r, nonce++, ETA2);
  const u = Array.from({ length: K }, (_, i) => {
    let acc = new Int32Array(256);
    for (let j = 0; j < K; j++) acc = addPolys(acc, multiplyNtts(a[j][i], yHat[j]));
    return addPolys(nttInverse(acc), e1[i]);
  });
  let vAcc = new Int32Array(256);
  for (let j = 0; j < K; j++) vAcc = addPolys(vAcc, multiplyNtts(tHat[j], yHat[j]));
  const mu = decompress(byteDecode(message, 1), 1);
  const v = addPolys(addPolys(nttInverse(vAcc), e2), mu);
  return concat(
    ...u.map((poly) => byteEncode(compress(poly, DU), DU)),
    byteEncode(compress(v, DV), DV),
  );
}

/** FIPS 203 Algorithm 17 (ML-KEM.Encaps_internal), m = 32 random bytes. */
export function mlkem768EncapsInternal(
  ek: Uint8Array,
  m: Uint8Array,
): { sharedSecret: Uint8Array; ciphertext: Uint8Array } {
  // Modulus check (FIPS 203 §7.2): re-encoding the decoded t-hat must
  // reproduce the encapsulation key exactly.
  for (let i = 0; i < K; i++) {
    const slice = ek.slice(i * 384, (i + 1) * 384);
    const reencoded = byteEncode(byteDecode(slice, 12), 12);
    for (let j = 0; j < 384; j++) {
      if (reencoded[j] !== slice[j]) throw new Error("Invalid ML-KEM encapsulation key");
    }
  }
  const g = sha3_512(concat(m, sha3_256(ek)));
  return { sharedSecret: g.slice(0, 32), ciphertext: kpkeEncrypt(ek, m, g.slice(32, 64)) };
}

/** FIPS 203 Algorithm 18 (ML-KEM.Decaps), dk from KeyGen_internal. */
export function mlkem768Decaps(dk: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  const sHat = Array.from({ length: K }, (_, i) =>
    byteDecode(dk.slice(i * 384, (i + 1) * 384), 12),
  );
  const ek = dk.slice(384 * K, 384 * K + 1184);
  const h = dk.slice(384 * K + 1184, 384 * K + 1184 + 32);
  const z = dk.slice(384 * K + 1184 + 32, 384 * K + 1184 + 64);
  // K-PKE.Decrypt (Algorithm 15)
  const u = Array.from({ length: K }, (_, i) =>
    decompress(byteDecode(ciphertext.slice(i * 320, (i + 1) * 320), DU), DU),
  );
  const v = decompress(byteDecode(ciphertext.slice(320 * K, 320 * K + 128), DV), DV);
  let acc = new Int32Array(256);
  for (let j = 0; j < K; j++) acc = addPolys(acc, multiplyNtts(sHat[j], ntt(u[j])));
  const w = subPolys(v, nttInverse(acc));
  const m = byteEncode(compress(w, 1), 1);
  const g = sha3_512(concat(m, h));
  const reencrypted = kpkeEncrypt(ek, m, g.slice(32, 64));
  let equal = reencrypted.length === ciphertext.length;
  for (let i = 0; i < ciphertext.length; i++) {
    if (reencrypted[i] !== ciphertext[i]) equal = false;
  }
  // Implicit rejection: J(z || c) = SHAKE256(z || c, 32).
  return equal ? g.slice(0, 32) : shake256(concat(z, ciphertext), 32);
}
