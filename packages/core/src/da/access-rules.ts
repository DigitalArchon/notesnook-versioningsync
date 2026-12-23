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
  RuleKey,
  isWider
} from "./access.js";

type ProfileValue = Pick<AccessProfile, "name" | "everything" | "askFirst">;
type Value = ProfileValue | AccessLevel | null;

/**
 * One thing set: a profile ("p/<profile>") or a rule in one
 * ("r/<profile>/<type>:<id>"). Null is a profile or rule taken away, which is
 * kept, so that a computer that missed it doesn't bring it back.
 */
export type AccessRecord = {
  key: string;
  value: Value;
  /** One more than the highest seen anywhere when it was set. */
  clock: number;
  /** The computer it was set on. */
  by: string;
};

export type AccessState = {
  records: Record<string, AccessRecord>;
  /** Set on another computer, and giving more than now: waits for the user. */
  pending: Record<string, AccessRecord>;
};

export const EMPTY_ACCESS: AccessState = { records: {}, pending: {} };

/**
 * The user's access profiles and their rules. Changes made on several
 * computers need no merging: for each thing, the one with the highest clock
 * holds, on every computer alike, in whatever order they arrive.
 *
 * What another computer sends that gives less access holds at once. What gives
 * more waits until the user says so here: a computer that was stolen while
 * signed in must not open the notes to AI tools on this one.
 *
 * Every function gives a new state, and changes none.
 */
export function profilesOf(state: AccessState): AccessProfile[] {
  const profiles = new Map<string, AccessProfile>();
  for (const { key, value } of Object.values(state.records)) {
    const [kind, id] = key.split("/");
    if (kind === "p" && value && typeof value === "object")
      profiles.set(id, {
        id,
        ...value,
        everything: levelOf(value.everything),
        askFirst: value.askFirst !== false,
        rules: {}
      });
  }
  for (const { key, value } of Object.values(state.records)) {
    const [kind, id, rule] = key.split("/");
    if (kind === "r" && typeof value === "string" && profiles.has(id))
      profiles.get(id)!.rules[rule as RuleKey] = levelOf(value);
  }
  return [...profiles.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function setAccess(
  state: AccessState,
  key: string,
  value: Value,
  by: string
): AccessState {
  const clock = 1 + highest(state);
  const { [key]: _, ...pending } = state.pending;
  return {
    records: { ...state.records, [key]: { key, value, clock, by } },
    pending
  };
}

export const profileKey = (profile: string) => `p/${profile}`;
export const ruleKey = (profile: string, rule: RuleKey) =>
  `r/${profile}/${rule}`;

/** Takes in what other computers have. */
export function mergeAccess(
  state: AccessState,
  incoming: unknown[],
  /** The user's own choice, off unless they make it. */
  withoutAsking = false
): AccessState {
  const records = { ...state.records };
  const pending = { ...state.pending };
  // a profile this computer never had is used by nothing here: it comes whole.
  // One that was removed can be: a tool set to it goes back to it with its ID
  const known = new Set(
    Object.keys(state.records)
      .filter((key) => key.startsWith("p/"))
      .map((key) => key.slice(2))
  );
  for (const record of incoming.filter(isRecord)) {
    const held = records[record.key];
    const waiting = pending[record.key];
    if (held && !isLater(record, held)) continue;
    if (waiting && !isLater(record, waiting)) continue;
    const isForKnown = known.has(record.key.split("/")[1]);
    if (isForKnown && !withoutAsking && widens(held?.value, record.value))
      pending[record.key] = record;
    else {
      records[record.key] = record;
      delete pending[record.key];
    }
  }
  return { records, pending };
}

export function acceptPending(state: AccessState): AccessState {
  return { records: { ...state.records, ...state.pending }, pending: {} };
}

/** Keeps what holds here, and has the other computers take it on too. */
export function refusePending(state: AccessState, by: string): AccessState {
  let next: AccessState = state;
  for (const key of Object.keys(state.pending))
    next = setAccess(next, key, state.records[key]?.value ?? null, by);
  return next;
}

/** What this computer tells the others: only what holds here. */
export const sharedAccess = (state: AccessState) =>
  Object.values(state.records);

function widens(now: Value | undefined, next: Value) {
  if (next && typeof next === "object") {
    if (!now || typeof now !== "object") return true;
    return (
      isWider(next.everything, now.everything) ||
      (now.askFirst && !next.askFirst)
    );
  }
  // without its rule, a note has whatever its notebooks or the profile give
  if (next === null) return !!now && now !== "write" && typeof now === "string";
  return typeof now === "string" ? isWider(next, now) : next !== "none";
}

function isLater(a: AccessRecord, b: AccessRecord) {
  return a.clock > b.clock || (a.clock === b.clock && a.by > b.by);
}

const highest = ({ records, pending }: AccessState) =>
  [...Object.values(records), ...Object.values(pending)].reduce(
    (max, { clock }) => Math.max(max, clock),
    0
  );

const isLevel = (value: unknown): value is AccessLevel =>
  ACCESS_LEVELS.includes(value as AccessLevel);

/** One this version doesn't know, such as a later version's, gives nothing. */
const levelOf = (value: unknown): AccessLevel =>
  isLevel(value) ? value : "none";

function isRecord(record: any): record is AccessRecord {
  if (
    typeof record?.key !== "string" ||
    typeof record.by !== "string" ||
    !Number.isSafeInteger(record.clock)
  )
    return false;
  const { key, value } = record;
  if (/^r\/[\w-]+\/(notebook|tag|color|note):[\w-]+$/.test(key))
    return value === null || isLevel(value);
  return (
    /^p\/[\w-]+$/.test(key) &&
    (value === null ||
      (typeof value?.name === "string" &&
        typeof value.askFirst === "boolean" &&
        isLevel(value.everything)))
  );
}
