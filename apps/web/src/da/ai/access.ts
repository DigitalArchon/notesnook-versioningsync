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
  ACCESS_LEVELS,
  AccessLevel,
  AccessProfile,
  AccessState,
  DatabaseUpdatedEvent,
  EMPTY_ACCESS,
  EVENTS,
  NoteAccess,
  RuleKey,
  acceptPending,
  mergeAccess,
  profileKey,
  profilesOf,
  refusePending,
  ruleKey,
  setAccess,
  sharedAccess
} from "@notesnook/core";
import { create } from "zustand";
import { db } from "../../common/db";
import { desktop } from "../../common/desktop-bridge";
import { useDAFeatures } from "../features";
import { useHistorySync } from "../history-sync";

export type AITool = {
  id: string;
  name: string;
  client: string;
  profile: string;
  addedAt: number;
};

/** One thing an AI tool did: what notes, never what was in them. */
export type AccessLogEntry = {
  at: number;
  tool: string;
  action: string;
  notes: { id: string; title: string }[];
};
const LOG_LENGTH = 500;

type AIAccess = {
  /** Whether there is a local access point: kept by the desktop part. */
  isOn: boolean;
  isHttpOn: boolean;
  httpPort: number;
  tools: AITool[];
  /** What a tool runs to reach the app. */
  command: string;
  error: string;
  access: AccessState;
  profiles: AccessProfile[];
  log: AccessLogEntry[];
  /** Goes up when a note's access may have changed. */
  version: number;
};

export const useAIAccess = create<AIAccess>(() => ({
  isOn: false,
  isHttpOn: false,
  httpPort: 27483,
  tools: [],
  command: "",
  error: "",
  access: EMPTY_ACCESS,
  profiles: [],
  log: [],
  version: 0
}));
const { getState, setState } = useAIAccess;

export async function initAIAccess() {
  if (!IS_DESKTOP_APP || !desktop) return;
  await rulesRead();
  await refresh();
}

let reading: Promise<void> | undefined;
/**
 * What was saved, read once. Every change waits for it: one made before would be
 * saved in place of all the rules there were.
 */
function rulesRead() {
  reading ??= readRules().catch((e) => {
    reading = undefined;
    throw e;
  });
  return reading;
}

async function readRules() {
  const access =
    ((await db.kv().read("daAIAccess")) as AccessState | undefined) ||
    EMPTY_ACCESS;
  const kept =
    ((await db.kv().read("daAIAccessLog")) as AccessLogEntry[] | undefined) ||
    [];
  const log = kept.map(withTitlesOnly);
  // earlier builds wrote down the beginning of each note's text too
  if (JSON.stringify(log) !== JSON.stringify(kept))
    await db.kv().write("daAIAccessLog", log);
  setState({ access, profiles: profilesOf(access), log });

  let timer: ReturnType<typeof setTimeout> | undefined;
  db.eventManager.subscribe(
    EVENTS.databaseUpdated,
    ({ collection }: DatabaseUpdatedEvent) => {
      if (!getState().isOn || !["relations", "notes"].includes(collection))
        return;
      clearTimeout(timer);
      timer = setTimeout(
        () => setState((state) => ({ version: state.version + 1 })),
        300
      );
    }
  );
  // the rules were for that account's notes, and went with them
  db.eventManager.subscribe(EVENTS.userLoggedOut, () =>
    setState({ access: EMPTY_ACCESS, profiles: [], log: [] })
  );
}

async function refresh() {
  if (desktop) setState(await desktop.da.mcp.settings.query());
}

export async function changeAIAccess(change: {
  isOn?: boolean;
  isHttpOn?: boolean;
  httpPort?: number;
}) {
  await rulesRead();
  if (change.isOn && !getState().profiles.length)
    await addProfile("My AI tools");
  await desktop?.da.mcp.change.mutate(change);
  await refresh();
}

export async function addTool(name: string, client: string, profile: string) {
  const { key } = await desktop!.da.mcp.addTool.mutate({
    name,
    client,
    profile
  });
  await refresh();
  return key;
}

export async function changeToolProfile(id: string, profile: string) {
  await desktop?.da.mcp.changeTool.mutate({ id, profile });
  await refresh();
}

export async function removeTool(id: string) {
  await desktop?.da.mcp.removeTool.mutate({ id });
  await refresh();
}

// Profiles and rules

const thisComputer = () => useHistorySync.getState().computer?.id || "this";

async function save(change: (access: AccessState) => AccessState) {
  await rulesRead();
  const before = getState().access;
  const access = change(before);
  if (JSON.stringify(access) === JSON.stringify(before)) return;
  setState((state) => ({
    access,
    profiles: profilesOf(access),
    version: state.version + 1
  }));
  await db.kv().write("daAIAccess", access);
}

export async function addProfile(
  name: string,
  settings: Partial<Pick<AccessProfile, "everything" | "askFirst">> = {}
) {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  await changeProfile(id, {
    name,
    everything: "none",
    askFirst: true,
    ...settings
  });
  return id;
}

export async function changeProfile(
  id: string,
  change: Partial<Pick<AccessProfile, "name" | "everything" | "askFirst">>
) {
  await save((access) => {
    const now = profilesOf(access).find((profile) => profile.id === id);
    const { name = "", everything = "none", askFirst = true } = now || {};
    return setAccess(
      access,
      profileKey(id),
      { name, everything, askFirst, ...change },
      thisComputer()
    );
  });
}

export const removeProfile = (id: string) =>
  save((access) => setAccess(access, profileKey(id), null, thisComputer()));

export function setRules(
  profile: string,
  keys: RuleKey[],
  level: AccessLevel | null
) {
  return save((access) =>
    keys.reduce(
      (access, key) =>
        setAccess(access, ruleKey(profile, key), level, thisComputer()),
      access
    )
  );
}

// Rules that sync between the user's computers

/** For history sync, which takes them along when the user wants that. */
export const sharedAccessRecords = {
  all: () => sharedAccess(getState().access),
  merge: (records: unknown[]) =>
    save((access) =>
      mergeAccess(access, records, useDAFeatures.getState().widenWithoutAsking)
    )
};

export const acceptWaiting = () => save(acceptPending);
export const refuseWaiting = () =>
  save((access) => refusePending(access, thisComputer()));

// The log

/** Which notes, never what is in them: a note can be locked later. */
export const withTitlesOnly = <T extends Pick<AccessLogEntry, "notes">>(
  entry: T
): T => ({
  ...entry,
  notes: entry.notes.map(({ id, title }) => ({ id, title }))
});

export async function logAccess(entry: Omit<AccessLogEntry, "at">) {
  await rulesRead();
  const log = [
    withTitlesOnly({ ...entry, at: Date.now() }),
    ...getState().log
  ].slice(0, LOG_LENGTH);
  setState({ log });
  await db.kv().write("daAIAccessLog", log);
}

export async function clearAccessLog() {
  await rulesRead();
  setState({ log: [] });
  await db.kv().write("daAIAccessLog", []);
}

// The most any profile gives for a note, for the marks in the lists

let asked = new Map<string, ((level: AccessLevel) => void)[]>();

export function widestLevel(noteId: string) {
  return new Promise<AccessLevel>((resolve) => {
    if (!asked.size) setTimeout(answerAsked, 20); // a screenful of notes at once
    asked.set(noteId, [...(asked.get(noteId) || []), resolve]);
  });
}

async function answerAsked() {
  const waiting = asked;
  asked = new Map();
  const ids = [...waiting.keys()];
  const widest = new Map<string, number>();
  for (const profile of getState().profiles)
    for (const [id, level] of await new NoteAccess(db, profile).levels(ids))
      widest.set(
        id,
        Math.max(widest.get(id) || 0, ACCESS_LEVELS.indexOf(level))
      );
  for (const [id, resolvers] of waiting)
    for (const resolve of resolvers)
      resolve(ACCESS_LEVELS[widest.get(id) || 0]);
}
