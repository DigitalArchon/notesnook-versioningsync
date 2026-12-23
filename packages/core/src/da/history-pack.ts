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

import type { SerializedKey } from "@notesnook/crypto";

/**
 * A pack: some of one computer's versions and deletion markers, compressed and
 * encrypted, as one file. A pack never changes once written: its name ends in
 * the hash of its bytes, so a file still on its way is told from a whole one.
 *
 *   "NNDA1" | key ID (8) | nonce (12) | AES-256-GCM(gzip(JSON))
 *
 * The key is derived from the Notesnook account's own encryption key, so only
 * computers signed in to the account can read or make packs. The folder's
 * account and computer are authenticated with it: a pack can't be passed off
 * as another computer's.
 */
const MAGIC = new TextEncoder().encode("NNDA1");
const KEY_ID = 8;
const NONCE = 12;
const HEADER = MAGIC.length + KEY_ID + NONCE;

export type PackKey = { id: string; key: CryptoKey };

export type PackedVersion = {
  id: string;
  noteId: string;
  dateCreated: number;
  /** Changes to a locked version without editing its text. Absent in older packs. */
  revision?: number;
  dateModified: number;
  locked: boolean;
  title: string;
  /** Neither is there if the note had only a title. */
  type: string;
  data: unknown;
  /** When its editor saved it, to the millisecond: see version-saves. */
  saves?: number[];
};

/**
 * All versions of a note up to a moment, or a single version, are deleted: one
 * made in an editor in its states up to a date, a received one in the states of
 * these dates. In older packs a version has neither, and all its states are.
 */
export type Marker = {
  noteId?: string;
  version?: string;
  until?: number;
  dates?: number[];
  at: number;
};

export type Pack = {
  v: 1;
  device: { id: string; name: string };
  versions: PackedVersion[];
  markers: Marker[];
  /** AI access rules, when they sync too. */
  access?: unknown[];
  /** Previously shared notes now kept only on this computer. */
  withdrawn?: string[];
};

export class IncompletePackError extends Error {}
export class UnknownKeyError extends Error {}

const encode = (text: string) => new TextEncoder().encode(text);
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const sha256 = async (bytes: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));

export async function derivePackKey(from: SerializedKey): Promise<PackKey> {
  if (!from.key) throw new Error("The account's key isn't unlocked.");
  const material = await crypto.subtle.importKey(
    "raw",
    encode(from.key),
    "HKDF",
    false,
    ["deriveKey", "deriveBits"]
  );
  const hkdf = (info: string) => ({
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(32),
    info: encode(`notesnook-da/${info}/1`)
  });
  return {
    key: await crypto.subtle.deriveKey(
      hkdf("pack"),
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    ),
    id: hex(
      new Uint8Array(
        await crypto.subtle.deriveBits(hkdf("key id"), material, KEY_ID * 8)
      )
    )
  };
}

/** The name of the account's folder: says nothing of the account itself. */
export async function accountFolder(userId: string) {
  return hex(await sha256(encode(`notesnook-da/${userId}`))).slice(0, 32);
}

export async function sealPack(pack: Pack, key: PackKey, account: string) {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE));
  const body = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: binding(account, pack.device.id)
    },
    key.key,
    await gzip(encode(JSON.stringify(pack)))
  );
  const bytes = new Uint8Array(HEADER + body.byteLength);
  bytes.set(MAGIC, 0);
  bytes.set(fromHex(key.id), MAGIC.length);
  bytes.set(nonce, MAGIC.length + KEY_ID);
  bytes.set(new Uint8Array(body), HEADER);
  const hash = hex(await sha256(bytes)).slice(0, 24);
  return { bytes, name: `${Date.now().toString(36)}-${hash}.nnh` };
}

export async function openPack(
  bytes: Uint8Array,
  name: string,
  device: string,
  account: string,
  keys: PackKey[]
): Promise<Pack> {
  const hash = hex(await sha256(bytes)).slice(0, 24);
  if (bytes.length <= HEADER || !name.endsWith(`-${hash}.nnh`))
    throw new IncompletePackError(name);
  if (hex(bytes.subarray(0, MAGIC.length)) !== hex(MAGIC))
    throw new Error(`${name} isn't a pack this version can read.`);
  const keyId = hex(bytes.subarray(MAGIC.length, MAGIC.length + KEY_ID));
  const key = keys.find((k) => k.id === keyId);
  if (!key) throw new UnknownKeyError(name);
  const body = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.subarray(MAGIC.length + KEY_ID, HEADER) as BufferSource,
      additionalData: binding(account, device)
    },
    key.key,
    bytes.subarray(HEADER) as BufferSource
  );
  const pack = JSON.parse(
    new TextDecoder().decode(await gunzip(new Uint8Array(body)))
  ) as Pack;
  if (pack.v !== 1 || pack.device?.id !== device)
    throw new Error(`${name} isn't a pack of ${device}.`);
  return pack;
}

const binding = (account: string, device: string) =>
  encode(`${account}/${device}`);

function fromHex(text: string) {
  return Uint8Array.from(text.match(/../g) || [], (byte) => parseInt(byte, 16));
}

const gzip = (bytes: Uint8Array) => pipe(bytes, new CompressionStream("gzip"));
const gunzip = (bytes: Uint8Array) =>
  pipe(bytes, new DecompressionStream("gzip"));

async function pipe(
  bytes: Uint8Array,
  through: CompressionStream | DecompressionStream
) {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(through as any);
  return new Uint8Array(await new Response(stream as any).arrayBuffer());
}
