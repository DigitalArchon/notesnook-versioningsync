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
import { diffLines } from "../../src/da/line-diff.js";

const show = (before: string, after: string) =>
  diffLines(before, after).map(
    ({ kind, text }) =>
      ({ same: " ", added: "+", removed: "-", skipped: "~" }[kind] + text)
  );

test("a change is shown with the lines around it", () => {
  const lines = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
  const changed = [...lines.slice(0, 4), "five", ...lines.slice(5)];
  expect(show(lines.join("\n"), changed.join("\n"))).toEqual([
    "~2 unchanged lines",
    " 3",
    " 4",
    "-5",
    "+five",
    " 6",
    " 7",
    "~2 unchanged lines"
  ]);
});

test("a new text, one taken away, and none changed", () => {
  expect(show("", "a\nb")).toEqual(["+a", "+b"]);
  expect(show("a\nb", "")).toEqual(["-a", "-b"]);
  expect(show("a\nb", "a\nb")).toEqual(["~2 unchanged lines"]);
});

test("lines that move or repeat give back both texts", () => {
  const random = (n: number, seed: number) =>
    Array.from({ length: n }, (_, i) => String((i * seed) % 7)).join("\n");
  for (let seed = 1; seed < 20; seed++) {
    const [a, b] = [random(30, seed), random(25, seed + 3)];
    const lines = diffLines(a, b, 1000);
    const of = (skip: string) =>
      lines
        .filter((l) => l.kind !== skip)
        .map((l) => l.text)
        .join("\n");
    expect(of("added")).toBe(a);
    expect(of("removed")).toBe(b);
  }
});

test("two long texts with nothing in common are quick", () => {
  const text = (word: string) =>
    Array.from({ length: 5000 }, (_, i) => word + i).join("\n");
  const start = Date.now();
  expect(diffLines(text("a"), text("b"))).toHaveLength(10_000);
  expect(Date.now() - start).toBeLessThan(1000);
});
