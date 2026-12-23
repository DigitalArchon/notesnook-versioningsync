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

import { ChildProcess, spawn } from "child_process";
import { randomBytes } from "crypto";
import { EventEmitter, once } from "events";
import { accessSync, constants, existsSync } from "fs";
import { chmod, mkdir, readFile, rm, writeFile } from "fs/promises";
import { Socket, connect } from "net";
import path from "path";
import { createInterface } from "readline";
import {
  Reply,
  ReplyReader,
  TorError,
  authenticate,
  bootstrapOf,
  isEvent,
  quoted
} from "./control";
import { ClientKey, OnionKey } from "./keys";

const TO_OPEN_CONTROL = 30_000;
const TO_REACH_THE_NETWORK = 300_000;
const TO_ANSWER = 60_000;
const TO_STOP = 3_000;

export type TorState = {
  step: "stopped" | "starting" | "connecting" | "ready" | "failed";
  progress: number;
  error?: string;
};

/**
 * The app's own tor. It runs only while something needs it, with a data folder
 * of its own and no regard for a tor or its settings the system may have. Its
 * control and SOCKS ports are sockets only this user can open, and SOCKS goes
 * to onion services only. It ends when the app does, however that ends:
 * __OwningControllerProcess, and TAKEOWNERSHIP once logged in.
 */
export class Tor extends EventEmitter {
  state: TorState = { step: "stopped", progress: 0 };
  private child?: ChildProcess;
  private control?: Socket;
  private waiting: {
    resolve(reply: Reply): void;
    reject(error: Error): void;
  }[] = [];
  private published = new Set<string>();
  private log: string[] = [];
  private starting?: Promise<void>;
  private run = 0;

  constructor(
    private readonly data: string,
    /** Its sockets' folder: short, as their paths can be 107 characters at most. */
    private readonly sockets: string,
    private readonly binary = findTor()
  ) {
    super();
  }

  get socks() {
    return path.join(this.sockets, "socks.sock");
  }

  /** Starts tor, and waits until it has reached the network. */
  start(): Promise<void> {
    if (this.state.step === "ready") return Promise.resolve();
    if (!this.starting) {
      const run = ++this.run;
      this.starting = this.open(run)
        .catch((e) => {
          if (run === this.run) {
            this.end();
            this.set({ step: "failed", progress: 0, error: e.message });
          }
          throw e;
        })
        .finally(() => {
          if (run === this.run) this.starting = undefined;
        });
    }
    return this.starting;
  }

  /** Ends tor. Never waited for: one that won't go is killed, and left. */
  stop() {
    this.run++;
    this.starting = undefined;
    this.end();
    this.set({ step: "stopped", progress: 0 });
  }

  private set(state: TorState) {
    this.state = state;
    this.emit("state", state);
  }

  private async open(run: number) {
    const stopped = () => {
      if (run !== this.run) throw new TorError("Tor was stopped.");
    };
    if (!this.binary)
      throw new TorError(
        "This build has no tor. Use the AppImage, or install tor."
      );
    this.set({ step: "starting", progress: 0 });
    this.published.clear();
    for (const folder of [this.data, this.sockets]) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await chmod(folder, 0o700);
    }
    const controlPath = path.join(this.sockets, "control.sock");
    await rm(controlPath, { force: true });
    await rm(this.socks, { force: true });
    const torrc = path.join(this.data, "torrc");
    const defaults = path.join(this.data, "torrc-defaults");
    await writeFile(
      torrc,
      [
        `DataDirectory ${quoted(path.join(this.data, "data"))}`,
        `SocksPort unix:${quoted(this.socks)} OnionTrafficOnly ExtendedErrors`,
        `ControlPort unix:${quoted(controlPath)}`,
        "CookieAuthentication 1",
        `__OwningControllerProcess ${process.pid}`,
        "Log notice stdout",
        "AvoidDiskWrites 1",
        ""
      ].join("\n"),
      { mode: 0o600 }
    );
    await writeFile(defaults, "", { mode: 0o600 });
    stopped();

    const child = spawn(
      this.binary,
      ["-f", torrc, "--defaults-torrc", defaults],
      {
        env: torEnvironment(this.binary),
        stdio: ["ignore", "pipe", "ignore"],
        detached: true
      }
    );
    this.child = child;
    this.log = [];
    createInterface({ input: child.stdout! }).on("line", (line) => {
      this.log = [...this.log.slice(-39), line];
    });
    let ended: Error | undefined;
    const onEnd = (e?: Error) => {
      ended = new TorError(
        `Tor stopped: ${e?.message || this.lastWarning() || "no reason given."}`
      );
      if (this.child !== child) return;
      this.failWaiting(ended);
      if (this.state.step === "ready") {
        this.end();
        this.set({ step: "failed", progress: 0, error: ended.message });
      }
    };
    child.on("error", onEnd);
    child.on("exit", () => onEnd());

    const until = Date.now() + TO_OPEN_CONTROL;
    while (!existsSync(controlPath)) {
      stopped();
      if (ended) throw ended;
      if (Date.now() > until) throw new TorError("Tor didn't start.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const control = connect(controlPath);
    this.control = control;
    const reader = new ReplyReader();
    control.setEncoding("utf8");
    control.on("data", (text: string) => {
      try {
        for (const reply of reader.feed(text)) this.onReply(reply);
      } catch (e) {
        control.destroy(e as Error);
      }
    });
    control.on("error", () => control.destroy());
    // without it tor can't be told anything any more, whether it runs or not
    control.on("close", () =>
      onEnd(new Error(this.lastWarning() || "it no longer answers."))
    );

    await this.command("PROTOCOLINFO 1");
    // read where the app's own tor writes it, not where this one says it is
    const cookie = await readFile(
      path.join(this.data, "data", "control_auth_cookie")
    );
    const nonce = randomBytes(32);
    const challenge = await this.command(
      `AUTHCHALLENGE SAFECOOKIE ${nonce.toString("hex")}`
    );
    await this.command(authenticate(cookie, nonce, challenge));
    await this.command("TAKEOWNERSHIP");
    stopped();
    this.set({ step: "connecting", progress: 0 });
    await this.command("SETEVENTS STATUS_CLIENT HS_DESC");
    const { lines } = await this.command("GETINFO status/bootstrap-phase");
    this.onBootstrap(lines.join(" "));
    await this.until(
      () => this.state.step === "ready",
      TO_REACH_THE_NETWORK,
      "Tor couldn't reach its network in five minutes: this network may block it.",
      () => {
        stopped();
        if (ended) throw ended;
      }
    );
  }

  private onReply(reply: Reply) {
    if (!isEvent(reply)) return this.waiting.shift()?.resolve(reply);
    const text = reply.lines.join(" ");
    const [event, action, address] = text.split(" ");
    if (event === "HS_DESC" && action === "UPLOADED")
      this.published.add(address);
    this.onBootstrap(text);
    this.emit("event");
  }

  private onBootstrap(text: string) {
    const progress = bootstrapOf(text);
    if (progress === undefined || this.state.step !== "connecting") return;
    this.set({ step: progress >= 100 ? "ready" : "connecting", progress });
  }

  private async until(
    isSo: () => boolean,
    limit: number,
    otherwise: string,
    check: () => void = () => undefined
  ) {
    const end = Date.now() + limit;
    while (!isSo()) {
      check();
      if (Date.now() > end) throw new TorError(otherwise);
      const wait = AbortSignal.timeout(1000);
      await once(this, "event", { signal: wait }).catch(() => undefined);
    }
  }

  private lastWarning() {
    const line = [...this.log].reverse().find((l) => /\[(err|warn)\]/.test(l));
    return line?.replace(/^.*?\[(err|warn)\] /, "").slice(0, 300);
  }

  private failWaiting(error: Error) {
    for (const { reject } of this.waiting.splice(0)) reject(error);
  }

  private end() {
    const { child, control } = this;
    this.child = undefined;
    this.control = undefined;
    control?.destroy(); // it owns tor, which now ends by itself
    this.failWaiting(new TorError("Tor stopped."));
    if (!child || child.exitCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), TO_STOP);
    child.once("exit", () => clearTimeout(timer));
    child.unref();
  }

  private async command(line: string, mayFail = false): Promise<Reply> {
    const { control } = this;
    if (!control) throw new TorError("Tor isn't running.");
    const reply = await new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(
        () => control.destroy(new TorError("Tor stopped answering.")),
        TO_ANSWER
      );
      const settle =
        <T>(then: (value: T) => void) =>
        (value: T) => {
          clearTimeout(timer);
          then(value);
        };
      this.waiting.push({ resolve: settle(resolve), reject: settle(reject) });
      control.write(`${line}\r\n`);
    });
    if (!mayFail && reply.status !== 250)
      throw new TorError(
        `Tor refused ${line.split(" ")[0]}: ${reply.lines.join(" ")}`
      );
    return reply;
  }

  /**
   * An onion service that passes to a socket, for as long as this tor runs.
   * With `clients`, only they can find it.
   */
  async addOnion(key: OnionKey, port: number, to: string, clients: string[]) {
    const flags = [
      "MaxStreamsCloseCircuit",
      ...(clients.length ? ["V3Auth"] : [])
    ];
    this.published.delete(key.address);
    const { lines } = await this.command(
      `ADD_ONION ${key.blob} Flags=${flags.join(",")} MaxStreams=32 ` +
        `PoWDefensesEnabled=1 Port=${port},unix:${to}` +
        clients.map((client) => ` ClientAuthV3=${client}`).join("")
    );
    if (!lines.includes(`ServiceID=${key.address}`))
      throw new TorError("Tor gave the service another address.");
  }

  async removeOnion(address: string) {
    this.published.delete(address);
    await this.command(`DEL_ONION ${address}`, true);
  }

  /** Until its descriptor has reached a directory, nobody can find an onion. */
  untilPublished(address: string, check?: () => void) {
    return this.until(
      () => this.published.has(address),
      120_000,
      "Tor couldn't publish this computer's address.",
      check
    );
  }

  async allowClient(address: string, key: ClientKey) {
    const { status } = await this.command(
      `ONION_CLIENT_AUTH_ADD ${address} ${key.blob}`,
      true
    );
    if (status < 250 || status > 252)
      throw new TorError("Tor didn't take a computer's key.");
  }

  /**
   * An onion that wasn't found is then looked for anew, not in a quarter of an
   * hour. Tor forgets the client keys with it: allowClient them again.
   */
  async forgetLookups() {
    await this.command("SIGNAL NEWNYM");
  }
}

/** The AppImage's own tor (AppRun names it), or the system's. */
function findTor() {
  const names = [
    process.env.NOTESNOOK_DA_TOR,
    ...(process.env.PATH || "").split(":").map((folder) => `${folder}/tor`)
  ];
  return names.find((name) => {
    if (!name || !path.isAbsolute(name)) return false;
    try {
      accessSync(name, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** Nothing of the app's own; and the libraries beside the AppImage's tor. */
function torEnvironment(binary: string): NodeJS.ProcessEnv {
  const { HOME, LANG } = process.env;
  return {
    HOME,
    LANG,
    PATH: "/usr/bin:/bin",
    ...(binary === process.env.NOTESNOOK_DA_TOR
      ? { LD_LIBRARY_PATH: path.dirname(binary) }
      : {})
  };
}
