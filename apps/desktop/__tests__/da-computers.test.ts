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

import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { EventEmitter } from "events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  truncate,
  utimes,
  writeFile
} from "fs/promises";
import { Socket, connect, createServer } from "net";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LAYOUT, MAX_PACK } from "../src/da/layout";
import { Packs } from "../src/da/tor/packs";
import { Peers } from "../src/da/tor/peers";
import { Tor } from "../src/da/tor/process";
import { Wire } from "../src/da/tor/wire";

vi.mock("electron", () => ({
  app: { getPath: () => "/nowhere", getVersion: () => "0" }
}));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "da-computers-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** A tor that is ready at once, and says what it was asked. */
class FakeTor extends EventEmitter {
  state: any = { step: "stopped", progress: 0 };
  socks = "/nowhere/socks.sock";
  asked: string[] = [];
  private to(step: string, error?: string) {
    this.state = { step, progress: 0, error };
    this.emit("state", this.state);
  }
  async start() {
    if (this.state.step !== "ready") this.to("ready");
  }
  stop() {
    this.to("stopped");
  }
  die() {
    this.to("failed", "Tor stopped: no reason given.");
  }
  async addOnion(_key: unknown, port: number) {
    this.asked.push(port === 7301 ? "own address" : "code's address");
  }
  async removeOnion() {}
  async allowClient() {}
  async untilPublished() {}
  async forgetLookups() {}
}

async function computer(id: string, name: string) {
  const at = join(dir, id);
  await mkdir(at, { recursive: true });
  const tor = new FakeTor();
  const peers: any = new Peers(tor as any, join(at, "c.json"), at, at);
  await peers.start({ id, name });
  const list = () =>
    peers.state().computers.map((c: { name: string }) => c.name);
  return { id, peers, tor, list };
}
type Computer = Awaited<ReturnType<typeof computer>>;

/** Two ends of a connection. */
let connections = 0;
async function wires() {
  const at = join(dir, `${connections++}.sock`);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(at, resolve));
  const other = new Promise<Socket>((resolve) =>
    server.once("connection", resolve)
  );
  const one = connect(at);
  const ends = [new Wire(one), new Wire(await other)];
  server.close();
  return ends;
}
async function sync(a: Computer, b: Computer) {
  const [one, two] = await wires();
  await Promise.all([a.peers.exchange(one, b.id), b.peers.exchange(two, a.id)]);
  one.close();
  two.close();
}
async function pair(a: Computer, b: Computer) {
  await a.peers.add(b.peers.me());
  await b.peers.add(a.peers.me());
  await sync(a, b);
}
async function threeComputers() {
  const desktop = await computer("a".repeat(16), "Desktop");
  const laptop = await computer("b".repeat(16), "Laptop");
  const office = await computer("c".repeat(16), "Office");
  await pair(desktop, laptop);
  await pair(desktop, office);
  await sync(desktop, laptop);
  await sync(laptop, office);
  const stop = () =>
    [desktop, laptop, office].forEach(({ peers }) => peers.stop());
  return { desktop, laptop, office, stop };
}

test.each([0, 1, 3])(
  "a removed computer stays removed, though it was renamed %i times",
  async (times) => {
    const { desktop, laptop, office, stop } = await threeComputers();
    for (let i = 1; i <= times; i++)
      await laptop.peers.start({ id: laptop.id, name: `Laptop ${i}` });
    await desktop.peers.remove(laptop.id);
    await sync(laptop, office);
    await sync(office, desktop);
    expect(desktop.list()).toEqual(["Office"]);
    expect(office.list()).toEqual(["Desktop"]);

    // it hears of it itself, and can be paired again
    await sync(office, laptop);
    expect(laptop.peers.state().wasRemoved).toBe(true);
    expect(laptop.list()).toEqual([]);
    await pair(office, laptop);
    await sync(office, desktop);
    expect(desktop.list()).toHaveLength(2);
    expect(laptop.list()).toEqual(["Desktop", "Office"]);
    await laptop.peers.start({ id: laptop.id, name: "Notebook" });
    await sync(laptop, desktop);
    expect(desktop.list()).toEqual(["Notebook", "Office"]);
    stop();
  }
);

test("a list from an earlier build works as it did, and is as sure from then on", async () => {
  const { desktop, laptop, office, stop } = await threeComputers();
  for (const { peers, id } of [desktop, laptop, office]) {
    const { name } = peers.stored;
    const file = join(dir, id, "c.json");
    peers.stop();
    const stored = JSON.parse(await readFile(file, "utf8"));
    delete stored.pairedAt;
    for (const member of Object.values<any>(stored.members))
      delete member.pairedAt;
    await writeFile(file, JSON.stringify(stored));
    await peers.start({ id, name });
  }
  for (const name of ["One", "Two", "Three"])
    await laptop.peers.start({ id: laptop.id, name });
  await desktop.peers.remove(laptop.id);
  await sync(laptop, office);
  await sync(office, desktop);
  expect(desktop.list()).toEqual(["Office"]);
  expect(office.list()).toEqual(["Desktop"]);
  stop();
});

test("this computer's address is published again after tor had to be started anew", async () => {
  const { desktop, stop } = await threeComputers();
  const { peers, tor } = desktop;
  peers.syncNow();
  await vi.waitFor(() => expect(tor.asked).toContain("own address"));
  tor.asked = [];
  tor.die();
  await peers.showCode();
  peers.cancelCode();
  peers.syncNow();
  await vi.waitFor(() => expect(tor.asked).toContain("own address"));

  // and a code that can't be found any more isn't shown
  await peers.showCode();
  expect(peers.state().pairing.isReady).toBe(true);
  tor.die();
  expect(peers.state().pairing).toBeUndefined();
  expect(peers.state().pairingError).toMatch("Tor stopped");
  stop();
});

test("what writes left behind goes after a day", async () => {
  const at = join(dir, ...LAYOUT, "a".repeat(32), "computerb");
  await mkdir(at, { recursive: true });
  const [old, fresh] = [".1-x.nnh.1.part", ".2-x.nnh.2.part"];
  for (const name of [old, fresh, "index.json"])
    await writeFile(join(at, name), "{}");
  const before = Date.now() / 1000 - 2 * 24 * 60 * 60;
  for (const name of [old, "index.json"])
    await utimes(join(at, name), before, before);
  await new Packs(dir, "computera").tidy();
  expect((await readdir(at)).sort()).toEqual([fresh, "index.json"]);
});

test("only a file of a pack's size is read from the folder", async () => {
  let ask!: (message: object) => void;
  const answers = new Map<number, any>();
  (process as any).parentPort = {
    on: (_: string, listener: typeof ask) => (ask = listener),
    postMessage: (answer: any) => answers.set(answer.id, answer)
  };
  await import("../src/da/folder-worker");
  let id = 0;
  const call = async (operation: string, input: object) => {
    const data = { id: ++id, operation, input };
    ask({ data });
    await vi.waitFor(() => expect(answers.has(data.id)).toBe(true));
    return answers.get(data.id);
  };
  const where = { folder: dir, account: "a".repeat(32), device: "computerb" };
  const at = join(dir, ...LAYOUT, where.account, where.device);
  await mkdir(at, { recursive: true });
  const name = (n: number) =>
    `${n}-${createHash("sha256")
      .update(String(n))
      .digest("hex")
      .slice(0, 24)}.nnh`;

  await writeFile(join(at, name(1)), "1");
  expect(await call("read", { ...where, name: name(1) })).toMatchObject({
    result: Buffer.from("1").toString("base64")
  });
  await writeFile(join(at, name(2)), "");
  await truncate(join(at, name(2)), MAX_PACK + 1);
  spawnSync("mkfifo", [join(at, name(3))]);
  await mkdir(join(at, name(4)));
  for (const n of [2, 3, 4])
    expect(await call("read", { ...where, name: name(n) })).toMatchObject({
      error: {}
    });

  const part = join(at, `.${name(5)}.part`);
  await writeFile(part, "");
  await utimes(part, 1, 1);
  const { result } = await call("list", where);
  expect(result).toHaveLength(4);
  expect(await readdir(at)).toHaveLength(4);
  expect((await call("exists", { at })).result).toBe(true);
  expect((await call("exists", { at: `${at}/none` })).result).toBe(false);
});

test("an AI tool reaches the app however little its client passes on", async () => {
  vi.stubEnv("HOME", dir);
  vi.stubEnv("XDG_RUNTIME_DIR", join(dir, "it's here"));
  vi.stubEnv("APPIMAGE", join(dir, "app"));
  await writeFile(
    join(dir, "app"),
    '#!/bin/sh\necho "$1 $NOTESNOOK_MCP_SOCKET"\n'
  );
  await chmod(join(dir, "app"), 0o755);
  const { launcherPath, writeLauncher } = await import(
    "../src/da/mcp/launcher"
  );
  writeLauncher();
  const { stdout } = spawnSync(launcherPath(), { env: {}, encoding: "utf8" });
  expect(stdout.trim()).toBe(`--mcp ${dir}/it's here/notesnook-da/mcp.sock`);
  // and an app of ours starts it, as the user would
  const open = spawnSync(launcherPath(), ["--open"], {
    env: {},
    encoding: "utf8"
  });
  expect(open.stdout).toBe(" \n");
});

const FAKE_TOR = `
const { createServer } = require("net"), { createHmac, randomBytes } = require("crypto");
const { readFileSync, mkdirSync, writeFileSync } = require("fs");
const torrc = readFileSync(process.argv[3], "utf8");
const at = (name) => torrc.match(new RegExp(name + '"(.*)"'))[1];
const data = at("DataDirectory "), cookie = randomBytes(32), nonce = randomBytes(32);
mkdirSync(data, { recursive: true }); writeFileSync(data + "/control_auth_cookie", cookie);
createServer((socket) => {
  socket.on("data", (text) => {
    for (const line of text.toString().trim().split("\\r\\n")) {
      if (line.startsWith("DEL_ONION")) return socket.destroy();
      if (line.startsWith("AUTHCHALLENGE")) {
        const hash = createHmac("sha256", "Tor safe cookie authentication server-to-controller hash")
          .update(Buffer.concat([cookie, Buffer.from(line.split(" ")[2], "hex"), nonce])).digest("hex");
        socket.write("250 AUTHCHALLENGE SERVERHASH=" + hash + " SERVERNONCE=" + nonce.toString("hex") + "\\r\\n");
      } else if (line.startsWith("GETINFO"))
        socket.write("250-status/bootstrap-phase=NOTICE BOOTSTRAP PROGRESS=100 TAG=done\\r\\n250 OK\\r\\n");
      else socket.write("250 OK\\r\\n");
    }
  });
}).listen(at("ControlPort unix:"));
setInterval(() => {}, 1000);
`;

test("a tor that runs but no longer answers is ended, and said to have failed", async () => {
  const binary = join(dir, "tor");
  await writeFile(binary, `#!${process.execPath}\n${FAKE_TOR}`);
  await chmod(binary, 0o755);
  const tor = new Tor(join(dir, "data"), join(dir, "run"), binary);
  await tor.start();
  expect(tor.state.step).toBe("ready");
  const { pid, exitCode } = (tor as any).child;
  expect(exitCode).toBeNull();
  await expect(tor.removeOnion("test")).rejects.toThrow("Tor stopped");
  expect(tor.state).toMatchObject({ step: "failed" });
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  // the next try starts another
  await tor.start();
  expect(tor.state.step).toBe("ready");
  tor.stop();
});
