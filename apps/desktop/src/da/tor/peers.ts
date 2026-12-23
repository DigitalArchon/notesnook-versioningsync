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

import { EventEmitter } from "events";
import { setTimeout as wait } from "timers/promises";
import { existsSync, readFileSync } from "fs";
import { mkdir, rm } from "fs/promises";
import { Server, createServer } from "net";
import path from "path";
import { clientKey, newSeed, onionKey, sharedSecret } from "./keys";
import { Indexes, Packs, put, removeOldParts } from "./packs";
import {
  Computer,
  PAIRING_PORT,
  isComputer,
  isSigned,
  newCode,
  newNonce,
  pairAsFirst,
  pairAsSecond,
  readCode,
  secretOf,
  sign
} from "./pairing";
import { Tor, TorState } from "./process";
import { Broken, Unreachable, Wire, WireError, connectTo } from "./wire";

const VERSION = 1;
const SYNC_PORT = 7301;
const EVERY = 5 * 60_000;
const AFTER_A_CHANGE = 10_000;
const FIRST_RETRY = 30_000;
const HELLO_LIMIT = 60_000;
const TO_FIND_THE_CODE = 4 * 60_000;
const MOST_COMPUTERS = 50;
const MOST_CONNECTIONS = 16;

/**
 * One of the user's other computers. Of two records the one of the later pairing
 * holds; then the one that says it was removed, which nothing but pairing it
 * again undoes; then the one with the higher clock.
 */
type Member = Computer & {
  clock: number;
  /** When it was last paired. Records of earlier builds don't have it. */
  pairedAt?: number;
  isRemoved?: boolean;
};
type Stored = {
  id: string;
  name: string;
  clock: number;
  pairedAt: number;
  onionSeed: string;
  clientSeed: string;
  members: Record<string, Member>;
  lastSync: Record<string, number>;
};

export type PeersState = {
  isOn: boolean;
  tor: TorState;
  computers: {
    id: string;
    name: string;
    lastSync?: number;
    isSyncing: boolean;
    error?: string;
  }[];
  /** The code shown, until another computer uses it. */
  pairing?: { code: string; isReady: boolean };
  pairingError?: string;
  /** The computer that last used a code shown here. */
  lastPaired?: { name: string; at: number };
  /** Another computer of the user's took this one off the list. */
  wasRemoved: boolean;
};

/**
 * Keeps the user's computers' packs the same with no one in between: each has
 * an onion service only the others can find, and they connect to each other
 * through Tor whenever two of them are on. The packs are encrypted with the
 * account's key before they get here (core's da/history-pack), so this knows
 * nothing of what is in them.
 */
export class Peers extends EventEmitter {
  private stored?: Stored;
  private packs?: Packs;
  private run = 0;
  private servers = new Map<string, Server>();
  private wires = new Set<Wire>();
  private syncing = new Set<string>();
  private errors: Record<string, string> = {};
  private pairing?: PeersState["pairing"] & { onion?: string };
  private pairingError?: string;
  private lastPaired?: PeersState["lastPaired"];
  private pairingAttempt?: AbortController;
  private wasRemoved = false;
  private timer?: NodeJS.Timeout;
  private runAt = Infinity;
  private failures = 0;
  private hasStaleLookups = false;
  private publishing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly tor: Tor,
    private readonly file: string,
    readonly folder: string,
    private readonly sockets: string
  ) {
    super();
    tor.on("state", (state: TorState) => {
      // the onions went with it: this computer's is made again with the next
      if (state.step === "failed" || state.step === "stopped")
        this.closeServer("sync");
      this.changedState();
      if (state.step !== "failed") return;
      if (this.pairing?.isReady) {
        this.pairingError = state.error;
        this.cancelCode();
      }
      // it stopped by itself, or never got through: tried again
      if (this.isNeeded()) this.schedule(EVERY);
    });
  }

  state(): PeersState {
    const { stored } = this;
    return {
      isOn: !!stored,
      tor: this.tor.state,
      computers: this.others().map(({ id, name }) => ({
        id,
        name,
        lastSync: stored?.lastSync[id],
        isSyncing: this.syncing.has(id),
        error: this.errors[id]
      })),
      pairing: this.pairing && {
        code: this.pairing.code,
        isReady: this.pairing.isReady
      },
      pairingError: this.pairingError,
      lastPaired: this.lastPaired,
      wasRemoved: this.wasRemoved
    };
  }

  async start(me: { id: string; name: string }) {
    if (this.stored?.id === me.id) {
      if (this.stored.name !== me.name) {
        this.stored.name = me.name;
        this.stored.clock++;
        await this.save();
        this.schedule(AFTER_A_CHANGE);
      }
      return;
    }
    this.stop();
    const run = this.run;
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    const stored = this.load(me);
    if (run !== this.run) return;
    this.stored = stored;
    this.packs = new Packs(this.folder, me.id);
    await this.save();
    for (const tidied of [
      removeOldParts(path.dirname(this.file)),
      this.packs.tidy()
    ])
      tidied.catch((e) => console.error("Couldn't tidy up:", e));
    this.changedState();
    if (this.isNeeded()) this.schedule(0);
  }

  stop() {
    this.run++;
    this.cancelTimer();
    this.pairingAttempt?.abort();
    this.pairingAttempt = undefined;
    for (const name of [...this.servers.keys()]) this.closeServer(name);
    for (const wire of this.wires) wire.close();
    this.pairing = undefined;
    this.stored = undefined;
    this.syncing.clear();
    this.errors = {};
    this.tor.stop();
    this.changedState();
  }

  /** This computer has new packs for the others. */
  changed() {
    if (this.isNeeded()) this.schedule(AFTER_A_CHANGE);
  }

  syncNow() {
    this.failures = 0;
    if (this.isNeeded()) this.schedule(0);
  }

  async remove(id: string) {
    const { stored } = this;
    const member = stored?.members[id];
    if (!stored || !member) return;
    stored.members[id] = {
      ...member,
      isRemoved: true,
      clock: this.nextClock()
    };
    await this.save();
    this.changedState();
    if (!this.isNeeded()) {
      this.cancelTimer();
      if (!this.pairing && !this.pairingAttempt) this.tor.stop();
      return;
    }
    this.publish();
    this.schedule(0); // so that the others hear of it
  }

  // Pairing

  /** Shows a code, and waits for another computer to use it, however long. */
  async showCode() {
    this.cancelCode();
    const pairing: NonNullable<Peers["pairing"]> = {
      code: newCode(),
      isReady: false
    };
    this.pairing = pairing;
    this.pairingError = undefined;
    this.changedState();
    const check = () => {
      if (this.pairing !== pairing) throw new Error("Cancelled.");
    };
    try {
      const secret = await secretOf(pairing.code);
      check();
      await this.tor.start();
      check();
      const to = await this.listen("pair", async (wire) => {
        const computer = await pairAsFirst(wire, this.me(), secret.proof);
        check(); // a code works once
        this.lastPaired = { name: computer.name, at: Date.now() };
        this.endCode();
        await this.add(computer);
        await this.exchange(wire, computer.id);
      });
      await this.tor.addOnion(secret.onion, PAIRING_PORT, to, []);
      pairing.onion = secret.onion.address;
      check();
      await this.tor.untilPublished(secret.onion.address, check);
      pairing.isReady = true;
      this.changedState();
    } catch (e) {
      if (this.pairing !== pairing) return;
      this.pairingError = (e as Error).message;
      this.cancelCode();
    }
  }

  cancelCode() {
    this.endCode();
    if (!this.isNeeded()) this.tor.stop();
  }

  private endCode() {
    const onion = this.pairing?.onion;
    this.pairing = undefined;
    this.closeServer("pair");
    if (onion) this.tor.removeOnion(onion).catch(() => undefined);
    this.changedState();
  }

  /** Uses a code another computer shows. Gives that computer's name. */
  async useCode(text: string) {
    const code = readCode(text);
    this.pairingAttempt?.abort();
    const attempt = (this.pairingAttempt = new AbortController());
    const { signal } = attempt;
    try {
      return await this.pair(code, signal);
    } finally {
      if (this.pairingAttempt === attempt) this.pairingAttempt = undefined;
    }
  }

  private async pair(code: ReturnType<typeof readCode>, signal: AbortSignal) {
    const check = () => {
      if (!signal.aborted && this.stored) return;
      throw new Error("Cancelled.");
    };
    const secret = await secretOf(code);
    check();
    await this.tor.start();
    check();
    const until = Date.now() + TO_FIND_THE_CODE;
    for (;;) {
      check();
      try {
        const wire = this.keep(
          await connectTo(
            this.tor.socks,
            secret.onion.address,
            PAIRING_PORT,
            signal
          )
        );
        try {
          check();
          const computer = await pairAsSecond(wire, this.me(), secret.proof);
          check();
          await this.add(computer, signal);
          check();
          this.wasRemoved = false;
          // Pairing is committed. A first exchange can take much longer and
          // belongs to sync, so it must not keep the Cancel dialog open.
          void this.exchange(wire, computer.id)
            .catch(() => undefined)
            .finally(() => this.drop(wire));
          return computer.name;
        } catch (error) {
          this.drop(wire);
          throw error;
        }
      } catch (e) {
        check();
        if (!(e instanceof Broken)) throw e;
        if (Date.now() > until) {
          if (!this.isNeeded()) this.tor.stop();
          throw new Error(
            "The other computer couldn't be found. Check that it still shows this code, and that it says it is ready."
          );
        }
        await wait(10_000, undefined, { signal }).catch(check);
        check();
        await this.forgetLookups();
      }
    }
  }

  cancelUse() {
    this.pairingAttempt?.abort();
    this.pairingAttempt = undefined;
    if (!this.isNeeded() && !this.pairing) this.tor.stop();
  }

  private async add(computer: Computer, signal?: AbortSignal) {
    const { stored } = this;
    if (!stored || signal?.aborted) throw new Error("Cancelled.");
    const { id, name, onion, client } = computer;
    const previous = stored.members[id];
    const member = {
      id,
      name,
      onion,
      client,
      clock: this.nextClock(),
      // later than any record of it here, whatever this computer's time is
      pairedAt: Math.max(Date.now(), (previous?.pairedAt || 0) + 1)
    };
    stored.members[id] = member;
    try {
      await this.save();
      if (this.stored !== stored || signal?.aborted)
        throw new Error("Cancelled.");
    } catch (error) {
      if (stored.members[id] === member) {
        if (previous) stored.members[id] = previous;
        else delete stored.members[id];
        if (signal?.aborted)
          await put(this.file, Buffer.from(JSON.stringify(stored)));
      }
      throw error;
    }
    delete this.errors[id];
    this.failures = 0;
    this.changedState();
    this.publish();
    this.schedule(FIRST_RETRY);
  }

  // Who there is

  private me(): Computer {
    const { stored } = this;
    if (!stored) throw new Error("Sync between computers is off.");
    return {
      id: stored.id,
      name: stored.name,
      onion: onionKey(Buffer.from(stored.onionSeed, "hex")).address,
      client: this.client().public
    };
  }

  private client = () =>
    clientKey(Buffer.from(this.stored?.clientSeed || "", "hex"));

  private others = () =>
    Object.values(this.stored?.members || {})
      .filter((member) => !member.isRemoved)
      .sort((a, b) => a.name.localeCompare(b.name));

  private isNeeded = () => this.others().length > 0;

  private nextClock = () =>
    1 +
    Math.max(
      this.stored?.clock || 0,
      ...Object.values(this.stored?.members || {}).map(({ clock }) => clock)
    );

  private load(me: { id: string; name: string }): Stored {
    if (existsSync(this.file))
      try {
        const stored = JSON.parse(readFileSync(this.file, "utf8")) as Stored;
        // a home folder copied to another computer has another ID: two must
        // never answer as one
        if (stored.id === me.id)
          return {
            ...stored,
            name: me.name,
            clock: stored.clock + (stored.name === me.name ? 0 : 1),
            pairedAt: stored.pairedAt || 0,
            members: Object.fromEntries(
              Object.values(stored.members).map((member) => [
                member.id,
                { ...member, pairedAt: member.pairedAt || 0 }
              ])
            )
          };
      } catch (e) {
        console.error("The list of computers can't be read:", e);
      }
    return {
      ...me,
      clock: 1,
      pairedAt: 0,
      onionSeed: newSeed(),
      clientSeed: newSeed(),
      members: {},
      lastSync: {}
    };
  }

  private save() {
    return put(this.file, Buffer.from(JSON.stringify(this.stored, null, 2)));
  }

  private async mergeMembers(records: unknown) {
    const { stored } = this;
    if (!stored || !Array.isArray(records)) return;
    let isChanged = false;
    for (const record of records.slice(0, MOST_COMPUTERS) as Member[]) {
      if (!isComputer(record) || !Number.isSafeInteger(record.clock)) continue;
      const { id, name, onion, client, clock } = record;
      if (!Number.isSafeInteger(record.pairedAt ?? 0)) continue;
      const isRemoved = record.isRemoved === true;
      if (id === stored.id) {
        if (!isLater(record, stored)) continue;
        isChanged = true;
        stored.clock = Math.max(clock, stored.clock);
        stored.pairedAt = record.pairedAt ?? stored.pairedAt;
        if (!isRemoved) continue;
        stored.members = {};
        this.wasRemoved = true;
        break;
      }
      const held = stored.members[id];
      if (held && !isLater(record, held)) continue;
      isChanged = true;
      stored.members[id] = {
        id,
        name,
        onion,
        client,
        clock,
        pairedAt: record.pairedAt ?? held?.pairedAt ?? 0,
        ...(isRemoved ? { isRemoved } : {})
      };
    }
    if (!isChanged) return;
    await this.save();
    this.changedState();
    if (this.isNeeded()) this.publish();
    else this.stopSoon();
  }

  private stopSoon() {
    this.cancelTimer();
    setTimeout(() => {
      if (!this.isNeeded() && !this.pairing && !this.pairingAttempt)
        this.tor.stop();
    }, 5000);
  }

  // Connections

  /** (Re)starts this computer's onion, for the computers there are now. */
  private publish() {
    const { run } = this;
    this.publishing = this.publishing
      .then(async () => {
        if (run !== this.run || !this.isNeeded()) return;
        if (this.tor.state.step !== "ready") return;
        const to = await this.listen("sync", (wire) => this.welcome(wire));
        await this.allowClients();
        const { onionSeed } = this.stored as Stored;
        const key = onionKey(Buffer.from(onionSeed, "hex"));
        await this.tor.removeOnion(key.address);
        await this.tor.addOnion(
          key,
          SYNC_PORT,
          to,
          this.others().map((member) => member.client)
        );
      })
      .catch((e) => console.error("Couldn't publish the onion service:", e));
    return this.publishing;
  }

  private async allowClients() {
    for (const { onion } of this.others())
      await this.tor.allowClient(onion, this.client());
  }

  private async forgetLookups() {
    this.hasStaleLookups = false;
    await this.tor.forgetLookups();
    await this.allowClients();
  }

  /** A socket in the app's own folder, which tor passes connections to. */
  private async listen(name: string, handle: (wire: Wire) => Promise<void>) {
    const at = path.join(this.sockets, `${name}.sock`);
    if (this.servers.has(name)) return at;
    await rm(at, { force: true });
    const server = createServer(async (socket) => {
      if (this.wires.size >= MOST_CONNECTIONS) return socket.destroy();
      const wire = this.keep(new Wire(socket));
      try {
        await handle(wire);
      } catch (e) {
        console.error("Another computer's connection:", (e as Error).message);
      } finally {
        this.drop(wire);
      }
    });
    this.servers.set(name, server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(at, resolve);
    });
    return at;
  }

  private closeServer(name: string) {
    this.servers.get(name)?.close();
    this.servers.delete(name);
  }

  private keep(wire: Wire) {
    this.wires.add(wire);
    return wire;
  }

  private drop(wire: Wire) {
    this.wires.delete(wire);
    wire.close();
  }

  /** Runs in at most `delay`: an earlier time already set stays. */
  private cancelTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.runAt = Infinity;
  }

  private schedule(delay: number) {
    if (!this.isNeeded() || Date.now() + delay >= this.runAt) return;
    clearTimeout(this.timer);
    this.runAt = Date.now() + delay;
    this.timer = setTimeout(() => this.syncAll(), delay);
  }

  private async syncAll() {
    this.cancelTimer();
    if (!this.isNeeded()) return;
    const { run } = this;
    let areAllDone = false;
    try {
      const wasReady = this.tor.state.step === "ready";
      await this.tor.start();
      if (run !== this.run || !this.isNeeded()) return;
      if (!wasReady || !this.servers.has("sync")) await this.publish();
      if (this.hasStaleLookups) await this.forgetLookups();
      const done = await Promise.all(
        this.others().map((member) => this.syncWith(member))
      );
      areAllDone = done.every(Boolean);
    } catch (e) {
      console.error("Couldn't sync with the other computers:", e);
    }
    if (run !== this.run || !this.isNeeded()) return;
    this.failures = areAllDone ? 0 : this.failures + 1;
    this.schedule(
      areAllDone
        ? EVERY
        : Math.min(EVERY, FIRST_RETRY * 2 ** (this.failures - 1))
    );
  }

  private async syncWith(member: Member) {
    if (this.syncing.has(member.id)) return true;
    let wire: Wire | undefined;
    try {
      wire = this.keep(
        await connectTo(this.tor.socks, member.onion, SYNC_PORT)
      );
      await this.greet(wire, member);
      await this.exchange(wire, member.id);
      return true;
    } catch (e) {
      if (e instanceof Unreachable && e.isUnknown) this.hasStaleLookups = true;
      this.errors[member.id] = (e as Error).message;
      this.changedState();
      return false;
    } finally {
      if (wire) this.drop(wire);
    }
  }

  /**
   * Tor lets only the user's computers find an onion, and proves whose it is.
   * This says and proves which of them has connected.
   */
  private async greet(wire: Wire, member: Member) {
    const { id } = this.me();
    const nonce = newNonce();
    await wire.send({ t: "hello", v: VERSION, id, nonce });
    const answer = await wire.receive(HELLO_LIMIT);
    if (answer.t === "refused")
      throw new WireError(String(answer.why).slice(0, 200));
    const secret = this.secretWith(member);
    const said = [nonce, String(answer.nonce), id, member.id];
    if (!isSigned(answer.proof, sign(secret, "server", ...said)))
      throw new WireError("It couldn't prove that it is that computer.");
    await wire.send({ t: "auth", proof: sign(secret, "client", ...said) });
  }

  private async welcome(wire: Wire) {
    const hello = await wire.receive(HELLO_LIMIT);
    const refuse = async (why: string) => {
      await wire.send({ t: "refused", why });
      throw new WireError(why);
    };
    if (hello.t !== "hello" || hello.v !== VERSION)
      return refuse("Its Notesnook DA is another version. Update both.");
    const member = this.others().find(({ id }) => id === hello.id);
    if (!member) return refuse("It doesn't have this computer on its list.");
    const secret = this.secretWith(member);
    const nonce = newNonce();
    const said = [String(hello.nonce), nonce, member.id, this.me().id];
    await wire.send({
      t: "hello",
      nonce,
      proof: sign(secret, "server", ...said)
    });
    const { proof } = await wire.receive(HELLO_LIMIT);
    if (!isSigned(proof, sign(secret, "client", ...said)))
      throw new WireError("It couldn't prove which computer it is.");
    await this.exchange(wire, member.id);
  }

  private secretWith = (member: Computer) =>
    sharedSecret(
      Buffer.from(this.stored?.clientSeed || "", "hex"),
      member.client
    );

  /** The same on both sides, both ways at once. */
  private async exchange(wire: Wire, id: string) {
    const { packs, stored, run } = this;
    if (!packs || !stored) return;
    this.syncing.add(id);
    this.changedState();
    let release = async () => {};
    try {
      const { clock, pairedAt } = stored;
      const own: Member = { ...this.me(), clock, pairedAt };
      const [, theirs] = await Promise.all([
        wire.send({
          t: "state",
          members: [own, ...Object.values(stored.members)],
          indexes: await packs.indexes()
        }),
        wire.receive()
      ]);
      if (run !== this.run) return;
      await this.mergeMembers(theirs.members);
      const indexes = (theirs.indexes || {}) as Indexes;
      release = packs.reserve(indexes);
      const wanted = await packs.lacking(indexes);
      const [, want] = await Promise.all([
        wire.send({ t: "want", packs: wanted }),
        wire.receive()
      ]);
      const [received] = await Promise.all([
        packs.receive(wire, wanted),
        packs.send(wire, want.packs)
      ]);
      await packs.settle(indexes);
      await Promise.all([wire.send({ t: "done" }), wire.receive()]);
      if (run !== this.run) return;
      stored.lastSync[id] = Date.now();
      delete this.errors[id];
      await this.save();
      if (received) {
        this.emit("received");
        this.schedule(AFTER_A_CHANGE); // a third computer may lack them too
      }
    } finally {
      this.syncing.delete(id);
      this.changedState();
      await release();
    }
  }

  private changedState() {
    this.emit("state", this.state());
  }
}

/** Whether a record of a computer holds rather than the one there is. */
function isLater(
  record: Pick<Member, "clock" | "pairedAt" | "isRemoved">,
  held: Pick<Member, "clock" | "pairedAt" | "isRemoved">
) {
  if (record.pairedAt !== undefined) {
    const { pairedAt = 0, isRemoved = false } = held;
    if (record.pairedAt !== pairedAt) return record.pairedAt > pairedAt;
    if ((record.isRemoved === true) !== isRemoved) return !isRemoved;
  }
  return record.clock > held.clock;
}
