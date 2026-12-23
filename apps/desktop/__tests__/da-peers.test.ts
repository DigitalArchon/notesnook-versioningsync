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

import { createHash } from "crypto";
import { EventEmitter } from "events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LAYOUT } from "../src/da/layout";
import { Packs, put } from "../src/da/tor/packs";
import { Peers } from "../src/da/tor/peers";

const pairing = vi.hoisted(() => ({ answer: vi.fn(), connect: vi.fn() }));
vi.mock("../src/da/tor/pairing", () => ({
  PAIRING_PORT: 7300,
  readCode: (code: string) => code,
  secretOf: async () => ({ onion: { address: "test" } }),
  pairAsSecond: pairing.answer
}));
vi.mock("../src/da/tor/wire", () => ({
  connectTo: pairing.connect,
  Broken: class extends Error {},
  WireError: class extends Error {}
}));
vi.mock("../src/da/tor/keys", () => ({
  onionKey: () => ({ address: "test" }),
  clientKey: () => ({ public: "test" }),
  newSeed: () => "00"
}));

let dir: string;
const me = { id: "computera", name: "A" };
const member = {
  id: "computerb",
  name: "B",
  clock: 2,
  onion: "test",
  client: "test"
};
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "da-peers-"));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

async function connected() {
  const file = join(dir, "peers.json");
  const tor = Object.assign(new EventEmitter(), {
    start: vi.fn(),
    stop: vi.fn(),
    state: { step: "stopped" }
  });
  const peers = new Peers(tor as any, file, dir, dir);
  await peers.start(me);
  await (peers as any).add(member);
  return { peers, tor, file };
}

test("cancelling while a reply is pending closes that connection and ignores the reply", async () => {
  const { peers, file } = await connected();
  let reply!: (member: object) => void;
  let waiting!: () => void;
  const ready = new Promise<void>((resolve) => (waiting = resolve));
  pairing.answer.mockImplementation(
    () =>
      new Promise((resolve) => {
        reply = resolve;
        waiting();
      })
  );
  const closed = vi.fn();
  pairing.connect.mockImplementation(
    async (_a, _b, _c, signal: AbortSignal) => {
      signal.addEventListener("abort", closed);
      return { close: vi.fn() };
    }
  );
  const result = peers.useCode("test");
  await ready;
  peers.cancelUse();
  expect(closed).toHaveBeenCalledOnce();
  reply({ ...member, id: "computerc" });
  await expect(result).rejects.toThrow("Cancelled");
  expect(peers.state().computers.map((c) => c.id)).toEqual([member.id]);
  expect(Object.keys(JSON.parse(await readFile(file, "utf8")).members)).toEqual(
    [member.id]
  );
  peers.stop();
});

test("a pack of an exchange that broke off goes once it is replaced", async () => {
  const account = "a".repeat(32);
  const at = join(dir, ...LAYOUT, account, member.id);
  const packs = new Packs(dir, me.id);
  const name = (n: number) =>
    `${n}-${createHash("sha256")
      .update(String(n))
      .digest("hex")
      .slice(0, 24)}.nnh`;
  const wire = (...answers: (number | Promise<number>)[]) =>
    ({
      receiveBytes: async () => {
        if (!answers.length) throw new Error("It broke off.");
        return Buffer.from(String(await answers.shift()));
      }
    } as any);
  const index = (seq: number, ...packs: number[]) => ({
    [account]: { [member.id]: { seq, packs: packs.map(name) } }
  });
  const sync = async (theirs: any, from: any) => {
    const release = packs.reserve(theirs);
    try {
      await packs.receive(from, await packs.lacking(theirs));
      await packs.settle(theirs);
    } finally {
      await release();
    }
  };
  const have = async () =>
    (await readdir(at)).filter((file) => file.endsWith(".nnh")).sort();

  await sync(index(1, 1), wire(1));
  await expect(sync(index(2, 1, 2, 3), wire(2))).rejects.toThrow("broke off");
  expect(await have()).toEqual([name(1), name(2)]);
  await sync(index(3, 1, 4), wire(4));
  expect(await have()).toEqual([name(1), name(4)]);

  // what another exchange is still fetching isn't taken from it
  let last!: (n: number) => void;
  const newer = sync(index(5, 5, 6), wire(5, new Promise((r) => (last = r))));
  await vi.waitFor(async () => expect(await have()).toContain(name(5)));
  await sync(index(4, 4), wire());
  expect(await have()).toEqual([name(4), name(5)]);
  last(6);
  await newer;
  expect(await have()).toEqual([name(5), name(6)]);
});

test("a slower exchange with an older index takes nothing from a newer one", async () => {
  const { peers } = await connected();
  const account = "a".repeat(32);
  const writer = "computerc";
  const at = join(dir, ...LAYOUT, account, writer);
  const pack = (text: string) =>
    `${text}-${createHash("sha256")
      .update(text)
      .digest("hex")
      .slice(0, 24)}.nnh`;
  const have = async () =>
    (await readdir(at))
      .filter((file) => file.endsWith(".nnh"))
      .map((file) => file.split("-")[0])
      .sort();
  /** A computer that has these packs, and wants nothing until `end`. */
  const exchange = (seq: number, texts: string[], lacking: string[]) => {
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    const files = lacking.map((text) => Buffer.from(text));
    const answers = [
      async () => ({
        members: [],
        indexes: { [account]: { [writer]: { seq, packs: texts.map(pack) } } }
      }),
      async () => ({ packs: [[account, writer, pack("none")]] }),
      async () => ({})
    ];
    const wire = {
      send: async () => {},
      receive: () => answers.shift()!(),
      receiveBytes: async () => files.shift(),
      sendBytes: () => ended
    };
    const done: Promise<void> = (peers as any).exchange(wire, member.id);
    done.catch(() => undefined); // it can break off before it is looked at
    return { end, done };
  };

  const older = exchange(2, ["two"], ["two"]);
  await vi.waitFor(async () => expect(await have()).toEqual(["two"]));
  const newer = exchange(3, ["three"], ["three"]);
  await vi.waitFor(async () => expect(await have()).toEqual(["three", "two"]));
  older.end();
  await older.done;
  expect(await have()).toEqual(["three", "two"]);
  newer.end();
  await newer.done;
  expect(await have()).toEqual(["three"]);

  // and what was spared for one that then broke off goes with it
  const broken = exchange(5, ["five", "six"], ["five"]);
  await vi.waitFor(async () => expect(await have()).toContain("five"));
  broken.end();
  await expect(broken.done).rejects.toThrow();
  const last = exchange(6, ["seven"], ["seven"]);
  last.end();
  await last.done;
  expect(await have()).toEqual(["seven"]);
  peers.stop();
});

test("removing the last peer cancels scheduled sync", async () => {
  vi.useFakeTimers();
  const { peers, tor } = await connected();
  peers.changed();
  await peers.remove(member.id);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(tor.start).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  peers.stop();
});

test("parallel indexes and peer state writes keep the latest complete state", async () => {
  const packs = new Packs(dir, me.id);
  const account = "a".repeat(32);
  const folder = join(dir, ...LAYOUT, account, me.id);
  await mkdir(folder, { recursive: true });
  const name = "1-" + "0".repeat(24) + ".nnh";
  await writeFile(join(folder, name), "test");
  const snapshots = await Promise.all([
    packs.indexes(),
    packs.indexes(),
    packs.indexes()
  ]);
  for (const snapshot of snapshots)
    expect(snapshot[account][me.id]).toEqual({ seq: 1, packs: [name] });
  const state = join(dir, "state");
  await Promise.all([1, 2, 3].map((n) => put(state, Buffer.from(String(n)))));
  expect(await readFile(state, "utf8")).toBe("3");
  expect(await readdir(folder)).toEqual(
    expect.arrayContaining([name, "index.json"])
  );
});
