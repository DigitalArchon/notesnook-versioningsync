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
  createHmac,
  randomBytes,
  randomInt,
  scrypt,
  timingSafeEqual
} from "crypto";
import { CLIENT, OnionKey, hkdf, isAddress, onionKey } from "./keys";
import { Wire, WireError } from "./wire";

/**
 * Adding a computer to the user's others: a code shown on one is typed on the
 * other. It is 16 digits: 15 random ones and a check digit. Both work out the
 * same secret from it, and from that an onion's key: the first computer waits
 * there, and nobody without the code can know where that is. It is worked out
 * slowly on purpose (scrypt), so that codes can't be tried in number. A code
 * works once.
 */
export const PAIRING_PORT = 7300;
const DIGITS = 16;

/** What a computer says of itself to the others. */
export type Computer = {
  id: string;
  name: string;
  onion: string;
  client: string;
};

export type CodeSecret = { onion: OnionKey; proof: Buffer };

// H. M. Damm's check digit: catches any wrong digit, and any two swapped
const DAMM = [
  "0317598642",
  "7092154863",
  "4206871359",
  "1750983426",
  "6123045978",
  "3674209581",
  "5869720134",
  "8945362017",
  "9438617205",
  "2581436790"
];
const check = (digits: string) =>
  [...digits].reduce((at, digit) => Number(DAMM[at][Number(digit)]), 0);

export function newCode() {
  const digits = Array.from({ length: DIGITS - 1 }, () => randomInt(10)).join(
    ""
  );
  return `${digits}${check(digits)}`;
}

/** A code as the user typed it, spaces and all. */
export function readCode(text: string) {
  const code = text.replace(/[\s\-.]/g, "");
  if (!/^\d+$/.test(code) || code.length !== DIGITS)
    throw new Error("A code has 16 digits. The other computer shows it.");
  if (check(code))
    throw new Error("That isn't the code: a digit may be wrong.");
  return code;
}

export async function secretOf(code: string): Promise<CodeSecret> {
  const secret = await new Promise<Buffer>((resolve, reject) =>
    scrypt(
      code,
      "notesnook-da tor pairing 1",
      32,
      { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (e, key) => (e ? reject(e) : resolve(key))
    )
  );
  return {
    onion: onionKey(hkdf(secret, "pairing onion")),
    proof: hkdf(secret, "pairing proof")
  };
}

export const isComputer = (value: any): value is Computer =>
  typeof value?.id === "string" &&
  /^[a-z0-9]{8,32}$/.test(value.id) &&
  typeof value.name === "string" &&
  value.name.length <= 100 &&
  typeof value.onion === "string" &&
  isAddress(value.onion) &&
  typeof value.client === "string" &&
  CLIENT.test(value.client);

export const sign = (key: Buffer, ...parts: string[]) =>
  createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");

export function isSigned(given: unknown, expected: string) {
  const [a, b] = [Buffer.from(String(given)), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

export const newNonce = () => randomBytes(32).toString("hex");

const both = (first: Computer, second: Computer, a: string, b: string) => [
  JSON.stringify([first.id, first.name, first.onion, first.client]),
  JSON.stringify([second.id, second.name, second.onion, second.client]),
  a,
  b
];
const NOT_PAIRING = "The other computer sent something that isn't a pairing.";
const OWN_CODE = "That is this computer's own code.";
const PAIRING_LIMIT = 60_000;

/** On the computer that shows the code. Gives the one that has typed it. */
export async function pairAsFirst(wire: Wire, me: Computer, key: Buffer) {
  const { t, computer, nonce } = await wire.receive(PAIRING_LIMIT);
  if (t !== "pair" || !isComputer(computer) || typeof nonce !== "string")
    throw new WireError(NOT_PAIRING);
  const mine = newNonce();
  const said = both(me, computer, mine, nonce);
  await wire.send({
    t: "pair",
    computer: me,
    nonce: mine,
    proof: sign(key, "first", ...said)
  });
  const { proof } = await wire.receive(PAIRING_LIMIT);
  if (!isSigned(proof, sign(key, "second", ...said)))
    throw new WireError("The other computer doesn't have the code.");
  if (computer.id === me.id) throw new WireError(OWN_CODE);
  return computer;
}

/** On the computer where the code was typed. Gives the one that shows it. */
export async function pairAsSecond(wire: Wire, me: Computer, key: Buffer) {
  const mine = newNonce();
  await wire.send({ t: "pair", computer: me, nonce: mine });
  const { t, computer, nonce, proof } = await wire.receive(PAIRING_LIMIT);
  if (t !== "pair" || !isComputer(computer) || typeof nonce !== "string")
    throw new WireError(NOT_PAIRING);
  if (computer.id === me.id) throw new WireError(OWN_CODE);
  const said = both(computer, me, nonce, mine);
  if (!isSigned(proof, sign(key, "first", ...said)))
    throw new WireError("The other computer doesn't have the code.");
  await wire.send({ t: "proof", proof: sign(key, "second", ...said) });
  return computer;
}
