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

import { Parser } from "htmlparser2";
import { linesOf, markdownBlocks } from "./markdown.js";

/**
 * Markdown can't hold all a note does: colours, underlined words, formulas,
 * callouts, embeds, the merged cells of a table. So a tool that rewrites a note
 * it read doesn't replace the note: each part that reads as it did stays the
 * very same, and only the others are made from what the tool wrote.
 */

/**
 * A piece of a note, and the pieces of Markdown it reads as. Empty paragraphs
 * can't be read: they go with what is before them.
 */
type Part = { html: string; reads: string[]; empty: string };

/** Beyond this many comparisons, only the beginning and the end are looked at. */
const MOST = 4_000_000;

/** A note as an AI tool reads it. */
export const noteToMarkdown = async (html: string) =>
  (await read(html)).markdown;

/** The note as it is after a tool wrote it anew. */
export async function rewriteNote(
  html: string,
  markdown: string
): Promise<string> {
  const { parts } = await read(html);
  const lines = linesOf(markdown);
  const blocks = markdownBlocks(lines);
  const pairs = pairUp(
    parts.flatMap((part) => part.reads),
    blocks.map((block) => block.html)
  );

  let result = "";
  let written = 0; // the first of the blocks not in the result yet
  let first = 0; // the place of a part's first piece among all of them
  let space = ""; // the empty paragraphs after a part that isn't there anymore
  const write = (until: number) => {
    if (written === until) return;
    for (; written < until; written++) result += blocks[written].html;
    result += space;
  };
  for (const { html, reads, empty } of parts) {
    const at = pairs[first];
    if (
      reads.length
        ? at !== undefined && reads.every((_, i) => pairs[first + i] === at + i)
        : !blocks.length
    ) {
      write(at ?? 0);
      result += html + empty;
      written += reads.length;
      space = "";
    } else space = empty;
    first += reads.length;
  }
  write(blocks.length);
  return result;
}

async function read(
  html: string
): Promise<{ markdown: string; parts: Part[] }> {
  const { Tiptap } = await import("../content-types/tiptap.js");
  const elements = topElements(html).map((html) => ({
    html,
    lines: toLines(new Tiptap(html).toMD())
  }));
  // each on lines of its own, with an empty one between
  const lines: string[] = [];
  const ends: number[] = [];
  for (const element of elements) {
    if (element.lines.length && lines.length) lines.push("");
    lines.push(...element.lines);
    ends.push(lines.length);
  }

  // What the Markdown is made of isn't always what the note is: two lists one
  // after the other read as one, code with ``` in it as several. A part ends
  // where both do.
  const parts: Part[] = [];
  const blocks = markdownBlocks(lines);
  let at = 0;
  elements.forEach(({ html, lines }, i) => {
    const last = parts[parts.length - 1];
    const isApart = !at || blocks[at - 1].to <= ends[i - 1];
    if (!last || (isApart && lines.length && last.reads.length))
      parts.push({ html, reads: [], empty: "" });
    else if (lines.length || !last.reads.length) {
      last.html += last.empty + html;
      last.empty = "";
    } else last.empty += html;
    const { reads } = parts[parts.length - 1];
    while (at < blocks.length && blocks[at].from < ends[i])
      reads.push(blocks[at++].html);
  });
  return { markdown: lines.join("\n"), parts };
}

function toLines(markdown: string) {
  const lines = linesOf(markdown).map((line) => line.trimEnd());
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  while (lines.length && !lines[0]) lines.shift();
  // code with a fence in it needs a longer one around it
  const inside = lines.slice(1, -1).map((line) => line.match(/^\s*(`{3,})/));
  if (lines[0]?.startsWith("```") && inside.some(Boolean)) {
    const longest = Math.max(...inside.map((fence) => fence?.[1].length || 0));
    const more = "`".repeat(longest - 2);
    lines[0] = more + lines[0];
    lines[lines.length - 1] = more + lines[lines.length - 1];
  }
  return lines;
}

/** The elements a note is made of, as they are written. */
function topElements(html: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let from = 0;
  const parser = new Parser({
    onopentag: () => void depth++,
    onclosetag: () => {
      if (--depth) return;
      found.push(html.slice(from, parser.endIndex + 1));
      from = parser.endIndex + 1;
    }
  });
  parser.end(html);
  if (from < html.length) found.push(html.slice(from));
  return found.join("") === html ? found : [html];
}

/** For each of the first, which of the others is the same, in their order. */
function pairUp(a: string[], b: string[]): (number | undefined)[] {
  const pairs: (number | undefined)[] = new Array(a.length);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start])
    pairs[start] = start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1])
    pairs[--endA] = --endB;

  const width = endB - start + 1;
  if ((endA - start + 1) * width > MOST) return pairs;
  // the length of the longest run in common from each pair of places on
  const common = new Uint32Array((endA - start + 1) * width);
  const cell = (i: number, j: number) => (i - start) * width + j - start;
  for (let i = endA - 1; i >= start; i--)
    for (let j = endB - 1; j >= start; j--)
      common[cell(i, j)] =
        a[i] === b[j]
          ? common[cell(i + 1, j + 1)] + 1
          : Math.max(common[cell(i + 1, j)], common[cell(i, j + 1)]);
  for (let i = start, j = start; i < endA && j < endB; )
    if (a[i] === b[j]) pairs[i++] = j++;
    else if (common[cell(i + 1, j)] >= common[cell(i, j + 1)]) i++;
    else j++;
  return pairs;
}
