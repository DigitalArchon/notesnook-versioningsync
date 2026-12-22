/*
This file is part of Digital Archon's unofficial fork of Notesnook

Copyright (C) 2026 Digital Archon

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

import {
  KeyObject,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  randomBytes
} from "crypto";

/**
 * The keys of the onion services the user's computers reach each other by.
 *
 * An onion's address is its ed25519 public key (Tor's rend-spec-v3): so it is
 * known here from the key's seed alone, before tor has it. Each computer has a
 * second key, x25519: a service lists those of the computers that may find it
 * (tor's client authorization), and to anyone else it isn't there.
 */
export const ADDRESS = /^[a-z2-7]{56}$/;
export const CLIENT = /^[A-Z2-7]{52}$/;

export type OnionKey = { address: string; blob: string };
export type ClientKey = { public: string; blob: string };

export const newSeed = () => randomBytes(32).toString("hex");

export function onionKey(seed: Buffer): OnionKey {
  const scalar = createHash("sha512").update(seed).digest();
  scalar[0] &= 248;
  scalar[31] = (scalar[31] & 127) | 64;
  return {
    address: addressOf(publicOf(privateKey("ed25519", seed))),
    blob: `ED25519-V3:${scalar.toString("base64")}`
  };
}

export function clientKey(seed: Buffer): ClientKey {
  return {
    public: base32(publicOf(privateKey("x25519", seed))),
    blob: `x25519:${seed.toString("base64")}`
  };
}

/** What two computers know together, from the one's private and the other's public key. */
export function sharedSecret(seed: Buffer, theirs: string) {
  return hkdf(
    diffieHellman({
      privateKey: privateKey("x25519", seed),
      publicKey: createPublicKey({
        key: Buffer.concat([
          Buffer.from("302a300506032b656e032100", "hex"),
          fromBase32(theirs)
        ]),
        format: "der",
        type: "spki"
      })
    }),
    "notesnook-da tor members"
  );
}

export function hkdf(secret: Buffer, what: string) {
  const extracted = createHmac("sha256", Buffer.alloc(32))
    .update(secret)
    .digest();
  return createHmac("sha256", extracted).update(`${what}\x01`).digest();
}

export function isAddress(text: string) {
  if (!ADDRESS.test(text)) return false;
  const raw = fromBase32(text.toUpperCase());
  return raw.length === 35 && addressOf(raw.subarray(0, 32)) === text;
}

function addressOf(key: Buffer) {
  const version = Buffer.from([3]);
  const checksum = sha3(
    Buffer.concat([Buffer.from(".onion checksum"), key, version])
  ).subarray(0, 2);
  return base32(Buffer.concat([key, checksum, version])).toLowerCase();
}

function privateKey(type: "ed25519" | "x25519", seed: Buffer) {
  const oid = type === "ed25519" ? "70" : "6e";
  return createPrivateKey({
    key: Buffer.concat([
      Buffer.from(`302e020100300506032b65${oid}04220420`, "hex"),
      seed
    ]),
    format: "der",
    type: "pkcs8"
  });
}

const publicOf = (key: KeyObject) =>
  createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32);

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32(bytes: Buffer) {
  let text = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    for (bits += 8; bits >= 5; bits -= 5)
      text += LETTERS[(value >> (bits - 5)) & 31];
    value &= (1 << bits) - 1;
  }
  return bits ? text + LETTERS[(value << (5 - bits)) & 31] : text;
}

function fromBase32(text: string) {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const letter of text) {
    value = (value << 5) | LETTERS.indexOf(letter);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 255);
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}

// SHA3-256, which an address's checksum is made with: Electron's crypto
// (BoringSSL) hasn't got it.
const MASK = (BigInt(1) << BigInt(64)) - BigInt(1);
const rotate = (x: bigint, by: number) =>
  by ? ((x << BigInt(by)) | (x >> BigInt(64 - by))) & MASK : x;

export function sha3(data: Buffer) {
  const rate = 136;
  const padded = Buffer.alloc((Math.floor(data.length / rate) + 1) * rate);
  data.copy(padded);
  padded[data.length] = 0x06;
  padded[padded.length - 1] |= 0x80;
  let state: bigint[] = new Array(25).fill(BigInt(0));
  for (let at = 0; at < padded.length; at += rate) {
    for (let i = 0; i < rate / 8; i++)
      state[i] ^= padded.readBigUInt64LE(at + i * 8);
    state = keccak(state);
  }
  const result = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) result.writeBigUInt64LE(state[i], i * 8);
  return result;
}

function keccak(a: bigint[]) {
  let lfsr = 1;
  for (let round = 0; round < 24; round++) {
    // theta
    const c = [0, 1, 2, 3, 4].map(
      (x) => a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20]
    );
    a = a.map((v, i) => v ^ c[(i + 4) % 5] ^ rotate(c[((i % 5) + 1) % 5], 1));
    // rho and pi
    const b = [...a];
    let [x, y] = [1, 0];
    for (let t = 0; t < 24; t++) {
      const from = a[x + 5 * y];
      [x, y] = [y, (2 * x + 3 * y) % 5];
      b[x + 5 * y] = rotate(from, (((t + 1) * (t + 2)) / 2) % 64);
    }
    // chi
    a = b.map((v, i) => {
      const row = i - (i % 5);
      return v ^ (~b[row + ((i + 1) % 5)] & MASK & b[row + ((i + 2) % 5)]);
    });
    // iota
    for (let j = 0; j < 7; j++) {
      if (lfsr & 1) a[0] ^= BigInt(1) << BigInt((1 << j) - 1);
      lfsr = lfsr & 0x80 ? ((lfsr << 1) ^ 0x71) & 0xff : lfsr << 1;
    }
  }
  return a;
}
