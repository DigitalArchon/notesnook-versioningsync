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

export type DiffLine = {
  kind: "same" | "added" | "removed" | "skipped";
  text: string;
};

/** Beyond this many comparisons, the changed part is shown as one block. */
const MOST = 4_000_000;

/** What changes from one text to another, a line at a time, for a person to judge. */
export function diffLines(
  before: string,
  after: string,
  around = 2
): DiffLine[] {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;

  const same = (lines: string[]): DiffLine[] =>
    lines.map((text) => ({ kind: "same", text }));
  return shorten(
    [
      ...same(a.slice(0, start)),
      ...changes(
        a.slice(start, a.length - end),
        b.slice(start, b.length - end)
      ),
      ...same(a.slice(a.length - end))
    ],
    around
  );
}

function changes(a: string[], b: string[]): DiffLine[] {
  const removed = (text: string): DiffLine => ({ kind: "removed", text });
  const added = (text: string): DiffLine => ({ kind: "added", text });
  if (!a.length || !b.length || a.length * b.length > MOST)
    return [...a.map(removed), ...b.map(added)];

  // the length of the longest run in common from each pair of places on
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1] + 1
          : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      result.push({ kind: "same", text: a[i++] });
      j++;
    } else if (common[(i + 1) * width + j] >= common[i * width + j + 1])
      result.push(removed(a[i++]));
    else result.push(added(b[j++]));
  }
  return [...result, ...a.slice(i).map(removed), ...b.slice(j).map(added)];
}

function shorten(lines: DiffLine[], around: number): DiffLine[] {
  const near = new Uint8Array(lines.length);
  lines.forEach(({ kind }, at) => {
    if (kind !== "same")
      near.fill(1, Math.max(0, at - around), at + around + 1);
  });
  const result: DiffLine[] = [];
  for (let at = 0; at < lines.length; at++) {
    if (near[at]) {
      result.push(lines[at]);
      continue;
    }
    let next = at;
    while (next < lines.length && !near[next]) next++;
    const count = next - at;
    result.push({
      kind: "skipped",
      text: `${count} unchanged ${count === 1 ? "line" : "lines"}`
    });
    at = next - 1;
  }
  return result;
}
