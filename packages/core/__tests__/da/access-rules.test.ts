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

import { expect, test } from "vitest";
import {
  AccessState,
  EMPTY_ACCESS,
  acceptPending,
  mergeAccess,
  profileKey,
  profilesOf,
  refusePending,
  ruleKey,
  setAccess,
  sharedAccess
} from "../../src/da/access-rules.js";

const cloud = { name: "Cloud", everything: "none", askFirst: true } as const;
const make = (by = "a") => {
  let state = setAccess(EMPTY_ACCESS, profileKey("cloud"), cloud, by);
  state = setAccess(state, ruleKey("cloud", "note:1"), "read", by);
  return state;
};
const rules = (state: AccessState) => profilesOf(state)[0]?.rules;
const send = (from: AccessState, to: AccessState) =>
  mergeAccess(to, sharedAccess(from));

test("a profile and its rules come whole to a computer that has none", () => {
  const b = send(make(), EMPTY_ACCESS);
  expect(b.pending).toEqual({});
  expect(profilesOf(b)).toEqual(profilesOf(make()));
});

test("less access holds at once, more waits", () => {
  const a = make();
  let b = send(a, EMPTY_ACCESS);
  let later = setAccess(a, ruleKey("cloud", "note:1"), "none", "a");
  later = setAccess(later, ruleKey("cloud", "note:2"), "read", "a");
  later = setAccess(later, ruleKey("cloud", "note:3"), "none", "a");
  b = send(later, b);
  expect(rules(b)).toEqual({ "note:1": "none", "note:3": "none" });
  expect(Object.keys(b.pending)).toEqual(["r/cloud/note:2"]);
  expect(rules(acceptPending(b))).toMatchObject({ "note:2": "read" });
});

test("a level this version doesn't know gives nothing, and it asks unless told not to", () => {
  const later = { name: "Later", everything: "" } as unknown as typeof cloud;
  let state = setAccess(EMPTY_ACCESS, profileKey("later"), later, "a");
  const level = "comment" as unknown as "read";
  state = setAccess(state, ruleKey("later", "note:1"), level, "a");
  expect(profilesOf(state)).toEqual([
    {
      id: "later",
      name: "Later",
      everything: "none",
      askFirst: true,
      rules: { "note:1": "none" }
    }
  ]);
});

test("everything that could widen waits", () => {
  const a = make();
  const b = send(a, EMPTY_ACCESS);
  for (const change of [
    setAccess(a, profileKey("cloud"), { ...cloud, everything: "read" }, "a"),
    setAccess(a, profileKey("cloud"), { ...cloud, askFirst: false }, "a"),
    setAccess(a, ruleKey("cloud", "note:1"), "write", "a"),
    setAccess(a, ruleKey("cloud", "note:1"), null, "a"), // back to its groups'
    setAccess(a, ruleKey("cloud", "tag:x"), "read", "a")
  ]) {
    const got = send(change, b);
    expect(profilesOf(got)).toEqual(profilesOf(b));
    expect(Object.keys(got.pending)).toHaveLength(1);
    expect(profilesOf(mergeAccess(b, sharedAccess(change), true))).toEqual(
      profilesOf(change)
    );
  }
});

test("a refusal holds here, and on the computer that asked", () => {
  const a = setAccess(make(), ruleKey("cloud", "note:2"), "write", "a");
  const b = refusePending(send(a, send(make(), EMPTY_ACCESS)), "b");
  expect(b.pending).toEqual({});
  expect(rules(b)["note:2"]).toBeUndefined();
  // taking its rule away gives less there: it holds without asking
  expect(rules(send(b, a))["note:2"]).toBeUndefined();
});

test("every computer ends the same, in whatever order things arrive", () => {
  const base = make();
  const changes = [
    setAccess(base, ruleKey("cloud", "note:1"), "none", "a"),
    setAccess(base, ruleKey("cloud", "note:1"), "write", "b"),
    setAccess(base, profileKey("cloud"), { ...cloud, name: "C" }, "c"),
    setAccess(base, ruleKey("cloud", "tag:x"), "none", "b")
  ];
  const orders = [
    [0, 1, 2, 3],
    [3, 2, 1, 0],
    [1, 3, 0, 2],
    [2, 0, 3, 1]
  ];
  const ends = orders.map((order) => {
    let state: AccessState = EMPTY_ACCESS;
    for (const i of [...order, ...order])
      state = mergeAccess(state, sharedAccess(changes[i]), true);
    return JSON.stringify(profilesOf(state));
  });
  expect(new Set(ends).size).toBe(1);
});

test("what was taken away doesn't come back from a computer that missed it", () => {
  const a = make();
  const gone = setAccess(a, profileKey("cloud"), null, "a");
  expect(profilesOf(gone)).toEqual([]);
  expect(profilesOf(send(a, gone))).toEqual([]);
  expect(profilesOf(send(gone, a))).toEqual([]);
});

test("nonsense from another computer is left out", () => {
  const state = mergeAccess(EMPTY_ACCESS, [
    null,
    5,
    "x",
    {},
    {
      key: "p/x",
      value: { name: "x", everything: "all", askFirst: true },
      clock: 1,
      by: "a"
    },
    { key: "p/x", value: { name: "x", everything: "read" }, clock: 1, by: "a" },
    { key: "r/x/note:1", value: "admin", clock: 1, by: "a" },
    { key: "r/x/../../note:1", value: "read", clock: 1, by: "a" },
    { key: "p/x", value: null, clock: Infinity, by: "a" }
  ]);
  expect(state).toEqual(EMPTY_ACCESS);
});
