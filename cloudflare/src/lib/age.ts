// age encryption (age-encryption.org/v1), X25519 and MLKEM768-X25519
// (X-Wing) recipient stanzas, per the C2SP age specification.
// Pure TypeScript: Workers/Pages WebCrypto does not guarantee X25519,
// ChaCha20-Poly1305, ML-KEM, or SHAKE, so only SHA-256 (HKDF/HMAC) comes
// from crypto.subtle; ML-KEM-768/SHA-3 live in ./mlkem.

import {
  mlkem768Decaps,
  mlkem768EncapsInternal,
  mlkem768KeyGenInternal,
  sha3_256,
  shake256,
} from "./mlkem";

export class AgeError extends Error {}

const AGE_INFO_X25519 = "age-encryption.org/v1/X25519";
const AGE_INFO_HEADER = "age-encryption.org/v1/header";
const STREAM_CHUNK_SIZE = 64 * 1024;

// ---------------------------------------------------------------- bech32

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function bech32Polymod(values: number[]): number {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const value of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) {
      if ((top >> i) & 1) chk ^= generators[i];
    }
  }
  return chk;
}

function bech32HrpExpand(hrp: string): number[] {
  const output: number[] = [];
  for (const char of hrp) output.push(char.charCodeAt(0) >> 5);
  output.push(0);
  for (const char of hrp) output.push(char.charCodeAt(0) & 31);
  return output;
}

function convertBits(
  data: ArrayLike<number>,
  from: number,
  to: number,
  pad: boolean,
): number[] | null {
  let acc = 0;
  let bits = 0;
  const output: number[] = [];
  const maxValue = (1 << to) - 1;
  for (let i = 0; i < data.length; i++) {
    acc = (acc << from) | data[i];
    bits += from;
    while (bits >= to) {
      bits -= to;
      output.push((acc >> bits) & maxValue);
    }
  }
  if (pad) {
    if (bits > 0) output.push((acc << (to - bits)) & maxValue);
  } else if (bits >= from || ((acc << (to - bits)) & maxValue) !== 0) {
    return null;
  }
  return output;
}

function bech32Encode(hrp: string, bytes: Uint8Array): string {
  const data = convertBits(bytes, 8, 5, true) as number[];
  const polymod = bech32Polymod([...bech32HrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (polymod >> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((value) => BECH32_CHARSET[value]).join("")}`;
}

function bech32Decode(value: string, expectedHrp: string): Uint8Array {
  const text = value.trim().toLowerCase();
  const separator = text.lastIndexOf("1");
  if (separator < 1) throw new AgeError("Invalid age key format");
  const hrp = text.slice(0, separator);
  if (hrp !== expectedHrp) throw new AgeError(`Invalid age key: expected ${expectedHrp}1...`);
  const dataPart = text.slice(separator + 1);
  if (dataPart.length < 6) throw new AgeError("Invalid age key format");
  const data: number[] = [];
  for (const char of dataPart) {
    const index = BECH32_CHARSET.indexOf(char);
    if (index < 0) throw new AgeError("Invalid age key format");
    data.push(index);
  }
  if (bech32Polymod([...bech32HrpExpand(hrp), ...data]) !== 1) {
    throw new AgeError("Invalid age key checksum");
  }
  const bytes = convertBits(data.slice(0, -6), 5, 8, false);
  if (!bytes) throw new AgeError("Invalid age key format");
  return new Uint8Array(bytes);
}

// ---------------------------------------------------------------- X25519

const P = (1n << 255n) - 19n;

function modPow(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let value = ((base % P) + P) % P;
  let exp = exponent;
  while (exp > 0n) {
    if (exp & 1n) result = (result * value) % P;
    value = (value * value) % P;
    exp >>= 1n;
  }
  return result;
}

function decodeLittleEndian(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i]);
  return value;
}

function encodeLittleEndian(value: bigint, length = 32): Uint8Array {
  const output = new Uint8Array(length);
  let rest = value;
  for (let i = 0; i < length; i++) {
    output[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return output;
}

/** RFC 7748 X25519. Exported for tests. */
export function x25519(scalarBytes: Uint8Array, uBytes: Uint8Array): Uint8Array {
  const scalar = new Uint8Array(scalarBytes);
  scalar[0] &= 248;
  scalar[31] &= 127;
  scalar[31] |= 64;
  const k = decodeLittleEndian(scalar);
  const uMasked = new Uint8Array(uBytes);
  uMasked[31] &= 127;
  const x1 = decodeLittleEndian(uMasked) % P;
  let x2 = 1n;
  let z2 = 0n;
  let x3 = x1;
  let z3 = 1n;
  let swap = 0n;
  const a24 = 121665n;
  for (let t = 254; t >= 0; t--) {
    const bit = (k >> BigInt(t)) & 1n;
    swap ^= bit;
    if (swap === 1n) {
      [x2, x3] = [x3, x2];
      [z2, z3] = [z3, z2];
    }
    swap = bit;
    const a = (x2 + z2) % P;
    const aa = (a * a) % P;
    const b = (x2 - z2 + P) % P;
    const bb = (b * b) % P;
    const e = (aa - bb + P) % P;
    const c = (x3 + z3) % P;
    const d = (x3 - z3 + P) % P;
    const da = (d * a) % P;
    const cb = (c * b) % P;
    x3 = (da + cb) ** 2n % P;
    z3 = (x1 * ((da - cb + P) % P) ** 2n) % P;
    x2 = (aa * bb) % P;
    z2 = (e * ((aa + a24 * e) % P)) % P;
  }
  if (swap === 1n) {
    [x2, x3] = [x3, x2];
    [z2, z3] = [z3, z2];
  }
  const result = (x2 * modPow(z2, P - 2n)) % P;
  return encodeLittleEndian(result);
}

const X25519_BASE_POINT = (() => {
  const base = new Uint8Array(32);
  base[0] = 9;
  return base;
})();

function x25519PublicKey(secret: Uint8Array): Uint8Array {
  return x25519(secret, X25519_BASE_POINT);
}

function isAllZero(bytes: Uint8Array): boolean {
  return bytes.every((byte) => byte === 0);
}

// ------------------------------------------------------- ChaCha20-Poly1305

function rotateLeft(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

function quarterRound(state: Uint32Array, a: number, b: number, c: number, d: number): void {
  state[a] = (state[a] + state[b]) >>> 0;
  state[d] = rotateLeft(state[d] ^ state[a], 16);
  state[c] = (state[c] + state[d]) >>> 0;
  state[b] = rotateLeft(state[b] ^ state[c], 12);
  state[a] = (state[a] + state[b]) >>> 0;
  state[d] = rotateLeft(state[d] ^ state[a], 8);
  state[c] = (state[c] + state[d]) >>> 0;
  state[b] = rotateLeft(state[b] ^ state[c], 7);
}

function readU32Le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

/** Exported for tests. */
export function chacha20Block(key: Uint8Array, nonce: Uint8Array, counter: number): Uint8Array {
  const constants = new TextEncoder().encode("expand 32-byte k");
  const state = new Uint32Array(16);
  for (let i = 0; i < 4; i++) state[i] = readU32Le(constants, i * 4);
  for (let i = 0; i < 8; i++) state[4 + i] = readU32Le(key, i * 4);
  state[12] = counter >>> 0;
  for (let i = 0; i < 3; i++) state[13 + i] = readU32Le(nonce, i * 4);
  const working = new Uint32Array(state);
  for (let round = 0; round < 10; round++) {
    quarterRound(working, 0, 4, 8, 12);
    quarterRound(working, 1, 5, 9, 13);
    quarterRound(working, 2, 6, 10, 14);
    quarterRound(working, 3, 7, 11, 15);
    quarterRound(working, 0, 5, 10, 15);
    quarterRound(working, 1, 6, 11, 12);
    quarterRound(working, 2, 7, 8, 13);
    quarterRound(working, 3, 4, 9, 14);
  }
  const output = new Uint8Array(64);
  for (let i = 0; i < 16; i++) {
    const value = (working[i] + state[i]) >>> 0;
    output[i * 4] = value & 0xff;
    output[i * 4 + 1] = (value >>> 8) & 0xff;
    output[i * 4 + 2] = (value >>> 16) & 0xff;
    output[i * 4 + 3] = (value >>> 24) & 0xff;
  }
  return output;
}

function chacha20Xor(
  key: Uint8Array,
  nonce: Uint8Array,
  counter: number,
  data: Uint8Array,
): Uint8Array {
  const output = new Uint8Array(data.length);
  for (let offset = 0, blockCounter = counter; offset < data.length; offset += 64, blockCounter++) {
    const block = chacha20Block(key, nonce, blockCounter);
    const length = Math.min(64, data.length - offset);
    for (let i = 0; i < length; i++) output[offset + i] = data[offset + i] ^ block[i];
  }
  return output;
}

/** Exported for tests. */
export function poly1305Tag(key: Uint8Array, message: Uint8Array): Uint8Array {
  const prime = (1n << 130n) - 5n;
  const rBytes = new Uint8Array(key.slice(0, 16));
  rBytes[3] &= 15;
  rBytes[7] &= 15;
  rBytes[11] &= 15;
  rBytes[15] &= 15;
  rBytes[4] &= 252;
  rBytes[8] &= 252;
  rBytes[12] &= 252;
  const r = decodeLittleEndian(rBytes);
  const s = decodeLittleEndian(key.slice(16, 32));
  let accumulator = 0n;
  for (let offset = 0; offset < message.length; offset += 16) {
    const block = message.slice(offset, offset + 16);
    const value = decodeLittleEndian(block) + (1n << BigInt(block.length * 8));
    accumulator = ((accumulator + value) * r) % prime;
  }
  return encodeLittleEndian((accumulator + s) % (1n << 128n), 16);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function pad16(data: Uint8Array): Uint8Array {
  const remainder = data.length % 16;
  return remainder === 0 ? new Uint8Array(0) : new Uint8Array(16 - remainder);
}

function lengthBlock(aadLength: number, ciphertextLength: number): Uint8Array {
  const output = new Uint8Array(16);
  const view = new DataView(output.buffer);
  view.setUint32(0, aadLength >>> 0, true);
  view.setUint32(8, ciphertextLength >>> 0, true);
  return output;
}

/** RFC 8439 ChaCha20-Poly1305 AEAD. Exported for tests. */
export function chacha20Poly1305Encrypt(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const polyKey = chacha20Block(key, nonce, 0).slice(0, 32);
  const ciphertext = chacha20Xor(key, nonce, 1, plaintext);
  const tag = poly1305Tag(
    polyKey,
    concatBytes(
      aad,
      pad16(aad),
      ciphertext,
      pad16(ciphertext),
      lengthBlock(aad.length, ciphertext.length),
    ),
  );
  return concatBytes(ciphertext, tag);
}

export function chacha20Poly1305Decrypt(
  key: Uint8Array,
  nonce: Uint8Array,
  ciphertextWithTag: Uint8Array,
  aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
  if (ciphertextWithTag.length < 16) throw new AgeError("age payload is truncated");
  const ciphertext = ciphertextWithTag.slice(0, -16);
  const tag = ciphertextWithTag.slice(-16);
  const polyKey = chacha20Block(key, nonce, 0).slice(0, 32);
  const expected = poly1305Tag(
    polyKey,
    concatBytes(
      aad,
      pad16(aad),
      ciphertext,
      pad16(ciphertext),
      lengthBlock(aad.length, ciphertext.length),
    ),
  );
  let difference = 0;
  for (let i = 0; i < 16; i++) difference |= tag[i] ^ expected[i];
  if (difference !== 0) throw new AgeError("age decryption failed: authentication tag mismatch");
  return chacha20Xor(key, nonce, 1, ciphertext);
}

// ------------------------------------------------------------- HKDF / HMAC

async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, data));
}

async function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array> {
  return hmacSha256(salt.length > 0 ? salt : new Uint8Array(32), ikm);
}

async function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const output = new Uint8Array(length);
  let previous: Uint8Array = new Uint8Array(0);
  let offset = 0;
  for (let counter = 1; offset < length; counter++) {
    previous = await hmacSha256(prk, concatBytes(previous, info, new Uint8Array([counter])));
    const take = Math.min(32, length - offset);
    output.set(previous.slice(0, take), offset);
    offset += take;
  }
  return output;
}

async function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string,
  length: number,
): Promise<Uint8Array> {
  const prk = await hkdfExtract(salt, ikm);
  return hkdfExpand(prk, new TextEncoder().encode(info), length);
}

// ------------------------------------------------------------------- keys

export type AgeRecipientType = "x25519" | "mlkem768-x25519";

export function ageRecipientType(recipient: string): AgeRecipientType {
  return /^age1pq1/i.test(recipient.trim()) ? "mlkem768-x25519" : "x25519";
}

/** Recipient bytes: 32-byte X25519 key, or 1216-byte MLKEM768-X25519 key. */
export function parseAgeRecipient(recipient: string): Uint8Array {
  if (ageRecipientType(recipient) === "mlkem768-x25519") {
    const bytes = bech32Decode(recipient, "age1pq");
    if (bytes.length !== 1216) throw new AgeError("Invalid MLKEM768-X25519 age public key length");
    return bytes;
  }
  const bytes = bech32Decode(recipient, "age");
  if (bytes.length !== 32) throw new AgeError("Invalid age public key length");
  return bytes;
}

export function ageIdentityType(identity: string): AgeRecipientType {
  return /^AGE-SECRET-KEY-PQ-/i.test(identity.trim()) ? "mlkem768-x25519" : "x25519";
}

/** Identity seed: 32 bytes for both X25519 and MLKEM768-X25519. */
export function parseAgeIdentity(identity: string): Uint8Array {
  const hrp =
    ageIdentityType(identity) === "mlkem768-x25519" ? "age-secret-key-pq-" : "age-secret-key-";
  const bytes = bech32Decode(identity, hrp);
  if (bytes.length !== 32) throw new AgeError("Invalid age secret key length");
  return bytes;
}

export function ageRecipientFromSecret(secret: Uint8Array): string {
  return bech32Encode("age", x25519PublicKey(secret));
}

// MLKEM768-X25519 (X-Wing) hybrid KEM, draft-ietf-hpke-pq / filippo.io/hpke-pq:
// the 32-byte identity seed expands via SHAKE256 to the 64-byte ML-KEM seed
// (d || z) followed by the 32-byte X25519 scalar; the recipient is
// ek_PQ (1184) || ek_T (32), Bech32 HRP "age1pq".
const XWING_LABEL = new Uint8Array([0x5c, 0x2e, 0x2f, 0x2f, 0x5e, 0x5c]);

interface HybridKeyMaterial {
  ekPQ: Uint8Array;
  dkPQ: Uint8Array;
  secretT: Uint8Array;
  ekT: Uint8Array;
}

function expandHybridSeed(seed: Uint8Array): HybridKeyMaterial {
  const expanded = shake256(seed, 96);
  const { ek, dk } = mlkem768KeyGenInternal(expanded.slice(0, 64));
  const secretT = expanded.slice(64, 96);
  return { ekPQ: ek, dkPQ: dk, secretT, ekT: x25519PublicKey(secretT) };
}

export function ageHybridRecipientFromSeed(seed: Uint8Array): string {
  const { ekPQ, ekT } = expandHybridSeed(seed);
  return bech32Encode("age1pq", concatBytes(ekPQ, ekT));
}

export function generateAgeKeyPair(type: AgeRecipientType = "x25519"): {
  "age-public-key": string;
  "age-secret-key": string;
} {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  if (type === "mlkem768-x25519") {
    return {
      "age-public-key": ageHybridRecipientFromSeed(secret),
      "age-secret-key": bech32Encode("age-secret-key-pq-", secret).toUpperCase(),
    };
  }
  return {
    "age-public-key": ageRecipientFromSecret(secret),
    "age-secret-key": bech32Encode("age-secret-key-", secret).toUpperCase(),
  };
}

export function deriveAgePublicKey(identity: string): string {
  const seed = parseAgeIdentity(identity);
  return ageIdentityType(identity) === "mlkem768-x25519"
    ? ageHybridRecipientFromSeed(seed)
    : ageRecipientFromSecret(seed);
}

// HPKE (RFC 9180) base mode, KEM MLKEM768-X25519 (0x647a), KDF HKDF-SHA256
// (0x0001), AEAD ChaCha20Poly1305 (0x0003), info per C2SP age specification.
const HPKE_INFO = "age-encryption.org/mlkem768x25519";
const HPKE_SUITE_ID = concatBytes(
  new TextEncoder().encode("HPKE"),
  new Uint8Array([0x64, 0x7a, 0x00, 0x01, 0x00, 0x03]),
);

async function hpkeLabeledExtract(
  salt: Uint8Array,
  label: string,
  ikm: Uint8Array,
): Promise<Uint8Array> {
  return hkdfExtract(
    salt,
    concatBytes(
      new TextEncoder().encode("HPKE-v1"),
      HPKE_SUITE_ID,
      new TextEncoder().encode(label),
      ikm,
    ),
  );
}

async function hpkeLabeledExpand(
  prk: Uint8Array,
  label: string,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const labeledInfo = concatBytes(
    new Uint8Array([(length >> 8) & 0xff, length & 0xff]),
    new TextEncoder().encode("HPKE-v1"),
    HPKE_SUITE_ID,
    new TextEncoder().encode(label),
    info,
  );
  return hkdfExpand(prk, labeledInfo, length);
}

async function hpkeKeySchedule(
  sharedSecret: Uint8Array,
): Promise<{ key: Uint8Array; nonce: Uint8Array }> {
  const pskIdHash = await hpkeLabeledExtract(new Uint8Array(0), "psk_id_hash", new Uint8Array(0));
  const infoHash = await hpkeLabeledExtract(
    new Uint8Array(0),
    "info_hash",
    new TextEncoder().encode(HPKE_INFO),
  );
  const context = concatBytes(new Uint8Array([0]), pskIdHash, infoHash); // mode_base = 0
  const secret = await hpkeLabeledExtract(sharedSecret, "secret", new Uint8Array(0));
  return {
    key: await hpkeLabeledExpand(secret, "key", context, 32),
    nonce: await hpkeLabeledExpand(secret, "base_nonce", context, 12),
  };
}

/** X-Wing combiner: SHA3-256(ss_PQ || ss_T || ct_T || ek_T || label). */
function xwingSharedSecret(
  ssPQ: Uint8Array,
  ssT: Uint8Array,
  ctT: Uint8Array,
  ekT: Uint8Array,
): Uint8Array {
  return sha3_256(concatBytes(ssPQ, ssT, ctT, ekT, XWING_LABEL));
}

/** Seal the file key to an MLKEM768-X25519 recipient; returns stanza enc + body. */
async function sealHybridFileKey(
  fileKey: Uint8Array,
  recipientKey: Uint8Array,
): Promise<{ enc: Uint8Array; body: Uint8Array }> {
  const ekPQ = recipientKey.slice(0, 1184);
  const ekT = recipientKey.slice(1184, 1216);
  let encapsulated: { sharedSecret: Uint8Array; ciphertext: Uint8Array };
  try {
    encapsulated = mlkem768EncapsInternal(ekPQ, crypto.getRandomValues(new Uint8Array(32)));
  } catch {
    throw new AgeError("Invalid MLKEM768-X25519 age public key");
  }
  const ephemeralSecret = crypto.getRandomValues(new Uint8Array(32));
  const ctT = x25519PublicKey(ephemeralSecret);
  const ssT = x25519(ephemeralSecret, ekT);
  if (isAllZero(ssT)) throw new AgeError("Invalid MLKEM768-X25519 age public key: low-order point");
  const sharedSecret = xwingSharedSecret(encapsulated.sharedSecret, ssT, ctT, ekT);
  const { key, nonce } = await hpkeKeySchedule(sharedSecret);
  return {
    enc: concatBytes(encapsulated.ciphertext, ctT),
    body: chacha20Poly1305Encrypt(key, nonce, fileKey),
  };
}

/** Open an mlkem768x25519 stanza body with the identity seed. */
async function openHybridFileKey(
  seed: Uint8Array,
  enc: Uint8Array,
  body: Uint8Array,
): Promise<Uint8Array> {
  const { dkPQ, secretT, ekT } = expandHybridSeed(seed);
  const ssPQ = mlkem768Decaps(dkPQ, enc.slice(0, 1088));
  const ctT = enc.slice(1088, 1120);
  const ssT = x25519(secretT, ctT);
  const sharedSecret = xwingSharedSecret(ssPQ, ssT, ctT, ekT);
  const { key, nonce } = await hpkeKeySchedule(sharedSecret);
  return chacha20Poly1305Decrypt(key, nonce, body);
}

// -------------------------------------------------------------- age format

function base64Encode(bytes: Uint8Array, padding = true): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.slice(i, i + 0x8000));
  }
  const encoded = btoa(binary);
  return padding ? encoded : encoded.replace(/=+$/, "");
}

function base64Decode(text: string): Uint8Array {
  const normalized = text.replace(/\s+/g, "");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new AgeError("Invalid base64 in age file");
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function wrap64(text: string): string {
  return text.replace(/(.{64})/g, "$1\n").replace(/\n$/, "");
}

async function headerMac(fileKey: Uint8Array, headerWithoutMac: string): Promise<string> {
  const macKey = await hkdfSha256(fileKey, new Uint8Array(0), AGE_INFO_HEADER, 32);
  const mac = await hmacSha256(macKey, new TextEncoder().encode(headerWithoutMac));
  return base64Encode(mac, false);
}

function streamNonce(counter: number, last: boolean): Uint8Array {
  const nonce = new Uint8Array(12);
  let value = counter;
  for (let i = 10; i >= 0 && value > 0; i--) {
    nonce[i] = value & 0xff;
    value = Math.floor(value / 256);
  }
  nonce[11] = last ? 1 : 0;
  return nonce;
}

/** Encrypt to an age recipient (X25519 or MLKEM768-X25519), ASCII-armored. */
export async function encryptAgeArmored(plaintext: Uint8Array, recipient: string): Promise<string> {
  const recipientKey = parseAgeRecipient(recipient);
  const fileKey = crypto.getRandomValues(new Uint8Array(16));
  let stanza: string;
  if (ageRecipientType(recipient) === "mlkem768-x25519") {
    const { enc, body } = await sealHybridFileKey(fileKey, recipientKey);
    stanza = `-> mlkem768x25519 ${base64Encode(enc, false)}\n${wrap64(base64Encode(body, false))}\n`;
  } else {
    const ephemeralSecret = crypto.getRandomValues(new Uint8Array(32));
    const ephemeralPublic = x25519PublicKey(ephemeralSecret);
    const sharedSecret = x25519(ephemeralSecret, recipientKey);
    if (isAllZero(sharedSecret)) throw new AgeError("Invalid age public key: low-order point");
    const wrappingKey = await hkdfSha256(
      sharedSecret,
      concatBytes(ephemeralPublic, recipientKey),
      AGE_INFO_X25519,
      32,
    );
    const encryptedFileKey = chacha20Poly1305Encrypt(wrappingKey, new Uint8Array(12), fileKey);
    stanza = `-> X25519 ${base64Encode(ephemeralPublic, false)}\n${wrap64(base64Encode(encryptedFileKey, false))}\n`;
  }
  const headerWithoutMac = `age-encryption.org/v1\n${stanza}---`;
  const header = `${headerWithoutMac} ${await headerMac(fileKey, headerWithoutMac)}\n`;

  const payloadNonce = crypto.getRandomValues(new Uint8Array(16));
  const payloadKey = await hkdfSha256(fileKey, payloadNonce, "payload", 32);
  const chunks: Uint8Array[] = [];
  if (plaintext.length === 0) {
    chunks.push(chacha20Poly1305Encrypt(payloadKey, streamNonce(0, true), plaintext));
  } else {
    for (
      let offset = 0, counter = 0;
      offset < plaintext.length;
      offset += STREAM_CHUNK_SIZE, counter++
    ) {
      const chunk = plaintext.slice(offset, offset + STREAM_CHUNK_SIZE);
      const last = offset + STREAM_CHUNK_SIZE >= plaintext.length;
      chunks.push(chacha20Poly1305Encrypt(payloadKey, streamNonce(counter, last), chunk));
    }
  }
  const binary = concatBytes(new TextEncoder().encode(header), payloadNonce, ...chunks);
  return `-----BEGIN AGE ENCRYPTED FILE-----\n${wrap64(base64Encode(binary))}\n-----END AGE ENCRYPTED FILE-----\n`;
}

/** Decrypt an armored (or binary) age file with an age identity. Used by tests. */
export async function decryptAge(
  input: string | Uint8Array,
  identity: string,
): Promise<Uint8Array> {
  const secret = parseAgeIdentity(identity);
  const identityType = ageIdentityType(identity);
  let binary: Uint8Array;
  if (typeof input === "string") {
    const match = input.match(
      /-----BEGIN AGE ENCRYPTED FILE-----([\s\S]*?)-----END AGE ENCRYPTED FILE-----/,
    );
    if (!match) throw new AgeError("Not an armored age file");
    binary = base64Decode(match[1]);
  } else {
    binary = input;
  }
  const headerEnd = findHeaderEnd(binary);
  const headerText = new TextDecoder().decode(binary.slice(0, headerEnd));
  const lines = headerText.split("\n");
  if (lines[0] !== "age-encryption.org/v1") throw new AgeError("Unsupported age file version");
  const footer = lines[lines.length - 1];
  const macMatch = footer.match(/^--- ([A-Za-z0-9+/]+)$/);
  if (!macMatch) throw new AgeError("Invalid age header footer");

  let fileKey: Uint8Array | undefined;
  for (let i = 1; i < lines.length - 1; i++) {
    const stanza = lines[i].match(/^-> (X25519|mlkem768x25519) ([A-Za-z0-9+/]+)$/);
    if (!stanza) continue;
    const bodyLines: string[] = [];
    while (i + 1 < lines.length - 1 && !lines[i + 1].startsWith("-> ")) {
      bodyLines.push(lines[++i]);
    }
    const encryptedFileKey = base64Decode(bodyLines.join(""));
    try {
      if (stanza[1] === "mlkem768x25519") {
        if (identityType !== "mlkem768-x25519") continue;
        const enc = base64Decode(stanza[2]);
        // Spec: reject before decrypting unless enc is 1120 and body 32 bytes.
        if (enc.length !== 1120 || encryptedFileKey.length !== 32) continue;
        fileKey = await openHybridFileKey(secret, enc, encryptedFileKey);
      } else {
        if (identityType !== "x25519") continue;
        const ephemeralPublic = base64Decode(stanza[2]);
        const sharedSecret = x25519(secret, ephemeralPublic);
        if (isAllZero(sharedSecret)) continue;
        const wrappingKey = await hkdfSha256(
          sharedSecret,
          concatBytes(ephemeralPublic, x25519PublicKey(secret)),
          AGE_INFO_X25519,
          32,
        );
        fileKey = chacha20Poly1305Decrypt(wrappingKey, new Uint8Array(12), encryptedFileKey);
      }
    } catch {
      // Not this stanza / wrong identity; keep looking.
    }
  }
  if (!fileKey)
    throw new AgeError("age decryption failed: no recipient stanza matched the secret key");

  const headerWithoutMac = headerText.slice(0, headerText.length - macMatch[1].length - 1);
  const expectedMac = await headerMac(fileKey, headerWithoutMac);
  if (expectedMac !== macMatch[1]) throw new AgeError("age decryption failed: header MAC mismatch");

  const payload = binary.slice(headerEnd + 1);
  if (payload.length < 16 + 16) throw new AgeError("age payload is truncated");
  const payloadNonce = payload.slice(0, 16);
  const payloadKey = await hkdfSha256(fileKey, payloadNonce, "payload", 32);
  const encrypted = payload.slice(16);
  const chunkSize = STREAM_CHUNK_SIZE + 16;
  const chunks: Uint8Array[] = [];
  for (let offset = 0, counter = 0; offset < encrypted.length; offset += chunkSize, counter++) {
    const chunk = encrypted.slice(offset, offset + chunkSize);
    const last = offset + chunkSize >= encrypted.length;
    if (!last && chunk.length !== chunkSize) throw new AgeError("age payload is truncated");
    chunks.push(chacha20Poly1305Decrypt(payloadKey, streamNonce(counter, last), chunk));
  }
  return concatBytes(...chunks);
}

function findHeaderEnd(binary: Uint8Array): number {
  const marker = new TextEncoder().encode("\n--- ");
  outer: for (let i = 0; i + marker.length <= binary.length; i++) {
    for (let j = 0; j < marker.length; j++) {
      if (binary[i + j] !== marker[j]) continue outer;
    }
    const newline = binary.indexOf(0x0a, i + marker.length);
    if (newline < 0) break;
    return newline;
  }
  throw new AgeError("Invalid age header");
}
