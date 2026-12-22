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
  EVENTS,
  DatabaseUpdatedEvent,
  HistorySync,
  HistorySyncResult,
  HistoryTransport,
  recordHistoryDeletions,
  stopRecordingHistoryDeletions
} from "@notesnook/core";
import { create } from "zustand";
import { db } from "../common/db";
import { desktop } from "../common/desktop-bridge";
import Config from "../utils/config";
import { useStore as useAppStore } from "../stores/app-store";
import { logger } from "../utils/logger";
import { sharedAccessRecords, useAIAccess } from "./ai/access";
import { useDAFeatures } from "./features";
import { followTor } from "./tor/peers";

const EVERY = 3 * 60 * 1000;
const AFTER_START = 5 * 1000;
/** Versions change with every pause in typing: wait for a longer one. */
const AFTER_A_CHANGE = 30 * 1000;
const COMPUTER = "da:computer";

type Computer = { id: string; name: string; machine: string };

export type Through = "folder" | "tor";

type HistorySyncStatus = {
  /** How it gets to the other computers. */
  through: Through;
  folder: string;
  computer?: Computer;
  isRunning: boolean;
  lastRun?: number;
  result?: HistorySyncResult;
  error?: string;
  /** Goes up whenever versions come in, for what shows them. */
  arrivals: number;
  /** The user's other computers: ID to name. */
  names: Record<string, string>;
};

const THROUGH = "da:history-through";

export const useHistorySync = create<HistorySyncStatus>(() => ({
  through: Config.get<Through>(THROUGH, "folder"),
  folder: "",
  isRunning: false,
  arrivals: 0,
  names: {}
}));
const { getState, setState } = useHistorySync;

let sync: HistorySync | undefined;
let signedIn = false;
let initialized = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Called once the database is ready: follows the switch from then on. */
export async function initHistorySync() {
  if (!IS_DESKTOP_APP || !desktop || initialized) return;
  initialized = true;
  signedIn = !!(await db.user.getUser());
  db.eventManager.subscribe(EVENTS.userLoggedOut, () => {
    signedIn = false;
    restart();
  });
  db.eventManager.subscribe(EVENTS.userLoggedIn, () => {
    signedIn = true;
    restart();
  });
  useAppStore.subscribe(
    (s) => s.isSyncEnabled,
    () => restart()
  );
  setState({
    folder: await desktop.da.historyFolder.query(),
    computer: await thisComputer()
  });
  useDAFeatures.subscribe((now, before) => {
    if (
      now.syncHistory !== before.syncHistory ||
      now.syncAIAccess !== before.syncAIAccess
    )
      restart();
  });
  useAIAccess.subscribe((now, before) => {
    if (now.access !== before.access && useDAFeatures.getState().syncAIAccess)
      schedule(AFTER_A_CHANGE);
  });
  db.eventManager.subscribe(
    EVENTS.databaseUpdated,
    (event: DatabaseUpdatedEvent) => {
      if (event.collection === "notehistory" || event.collection === "notes")
        schedule(AFTER_A_CHANGE);
    }
  );
  restart();
}

const deviceSyncEnabled = () =>
  useAppStore.getState().isSyncEnabled && Config.get("syncEnabled", true);

function restart() {
  clearTimeout(timer);
  timer = undefined;
  runAt = Infinity;
  runAgain = false;
  sync?.stop();
  sync = undefined;
  setState({
    isRunning: false,
    lastRun: undefined,
    names: {},
    error: undefined,
    result: undefined
  });

  const { computer, folder, through } = getState();
  const isChosen = useDAFeatures.getState().syncHistory && !!computer;
  // also while it is paused: the others hear of it later
  if (isChosen) recordHistoryDeletions(db, computer.id);
  else stopRecordingHistoryDeletions(db);
  const isOn = signedIn && deviceSyncEnabled() && isChosen;
  followTor(isOn && through === "tor" ? computer : undefined, syncHistoryNow);
  if (!isOn || (through === "folder" && !folder)) return;
  sync = new HistorySync(
    db,
    transport(through, computer.id, folder),
    computer,
    useDAFeatures.getState().syncAIAccess ? sharedAccessRecords : undefined
  );
  const current = sync;
  current
    .deviceNames()
    .then((names) => {
      if (sync === current) setState({ names });
    })
    .catch((error) => logger.error(error));
  schedule(AFTER_START);
}

/** Runs in at most `delay`: an earlier time already set stays. */
let runAt = Infinity;
let runAgain = false;
function schedule(delay: number) {
  if (!sync || Date.now() + delay >= runAt) return;
  clearTimeout(timer);
  runAt = Date.now() + delay;
  timer = setTimeout(syncHistoryNow, delay);
}

export async function syncHistoryNow() {
  clearTimeout(timer);
  runAt = Infinity;
  const current = sync;
  if (!current) return;
  if (getState().isRunning) return void (runAgain = true);
  setState({ isRunning: true });
  try {
    const result = await current.run();
    if (current !== sync) return;
    const names = await current.deviceNames();
    if (current !== sync) return;
    setState({
      result,
      error: result ? undefined : "Sign in to sync version history.",
      lastRun: Date.now(),
      arrivals:
        getState().arrivals + (result?.received || result?.removed ? 1 : 0),
      names
    });
  } catch (e) {
    logger.error(e as Error, "Couldn't sync version history");
    if (current === sync) setState({ error: (e as Error).message });
  } finally {
    if (current === sync) {
      setState({ isRunning: false });
      schedule(runAgain ? 1000 : EVERY);
      runAgain = false;
    }
  }
}

export async function chooseHistoryFolder() {
  const folder = await desktop?.da.chooseHistoryFolder.mutate();
  if (folder && folder !== getState().folder) {
    setState({ folder });
    restart();
  }
}

export function setThrough(through: Through) {
  Config.set(THROUGH, through);
  setState({ through });
  restart();
}

export function renameComputer(name: string) {
  const { computer } = getState();
  if (!computer || !name.trim() || name.trim() === computer.name) return;
  const renamed = { ...computer, name: name.trim() };
  Config.set(COMPUTER, renamed);
  setState({ computer: renamed });
  restart();
}

/**
 * This computer, to the user's others. It gets a new ID when its disk or home
 * folder has been copied to another machine: two must never write as one.
 */
async function thisComputer(): Promise<Computer> {
  const { machine, name } = await desktop!.da.computer.query();
  const known = Config.get<Computer | undefined>(COMPUTER);
  if (known?.machine === machine) return known;
  const computer = {
    id: Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join(""),
    name,
    machine
  };
  Config.set(COMPUTER, computer);
  return computer;
}

function transport(
  through: Through,
  device: string,
  expectedFolder: string
): HistoryTransport {
  const endpoint = desktop!.da;
  const destination = { through, expectedFolder, run: crypto.randomUUID() };
  return {
    stop: () => {
      void endpoint.stopHistory
        .mutate(destination.run)
        .catch((error) => logger.error(error));
    },
    list: (account) => endpoint.listPacks.query({ ...destination, account }),
    read: async (account, device, name) =>
      fromBase64(
        await endpoint.readPack.query({ ...destination, account, device, name })
      ),
    write: async (account, name, bytes) => {
      await endpoint.writePack.mutate({
        ...destination,
        account,
        device,
        name,
        data: toBase64(bytes)
      });
    },
    remove: async (account, name) => {
      await endpoint.removePack.mutate({
        ...destination,
        account,
        device,
        name
      });
    }
  };
}

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** What the settings page says of it. */
export function describeHistorySync(status: HistorySyncStatus) {
  if (!deviceSyncEnabled()) return "Sync is disabled on this device.";
  if (!signedIn) return "Sign in to sync version history.";
  if (status.through === "folder" && !status.folder)
    return "Choose a folder that a sync tool keeps the same on your computers.";
  if (status.error) return status.error;
  if (!status.lastRun) return "Not synced yet.";
  const { devices = [], waiting = 0, unreadable = 0 } = status.result || {};
  const at = new Date(status.lastRun).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
  return [
    devices.length
      ? `In sync with ${devices.map((d) => d.name).join(", ")} at ${at}.`
      : `Written at ${at}. No other computer has written here yet.`,
    waiting && `${files(waiting)} still arriving.`,
    unreadable && `${files(unreadable)} not readable with this account's key.`
  ]
    .filter(Boolean)
    .join(" ");
}
const files = (n: number) => (n === 1 ? "1 file is" : `${n} files are`);
