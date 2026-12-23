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

import { escapeHtml, inline } from "./markdown-inline.js";

/** Pictures given with a text, by the name it uses for them: data URLs. */
export type Pictures = ReadonlyMap<string, string>;

/** A part of a text that stands on its own: a paragraph, a list, a table. */
export type MarkdownBlock = {
  /** The lines it is made of: from the first to before the last. */
  from: number;
  to: number;
  html: string;
};

/**
 * Markdown to the HTML Notesnook's editor stores, for text that comes from AI
 * tools and apps. HTML in it is escaped and shown as text (but for a few tags
 * without attributes, such as <sup>), links only go where a link should, and
 * pictures become links, unless they were given with the text: nothing in a
 * tool's answer can run or load anything.
 */
export function markdownToHtml(markdown: string, pictures?: Pictures): string {
  return markdownBlocks(linesOf(markdown), pictures)
    .map((block) => block.html)
    .join("");
}

export const linesOf = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "\ufffd")
    .split("\n");

const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(?:\s+(.*))?$/;
const TASK = /^\[([ xX])\](?:\s+(.*))?$/;
const FENCE = /^\s*(`{3,}|~{3,})\s*([^`]*)$/;
const isNumber = (item: RegExpMatchArray) => /\d/.test(item[2]);
/** Quotes and lists inside one another, further than anyone means them. */
const DEEPEST = 20;

export function markdownBlocks(
  lines: string[],
  pictures?: Pictures,
  depth = 0
): MarkdownBlock[] {
  const result: MarkdownBlock[] = [];
  const inside = (lines: string[]) =>
    markdownBlocks(lines, pictures, depth + 1)
      .map((block) => block.html)
      .join("");
  const mayNest = depth < DEEPEST;

  for (let i = 0; i < lines.length; ) {
    const from = i;
    const add = (html: string) =>
      void result.push({ from, to: Math.min(i, lines.length), html });
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = line.match(FENCE);
    if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !closes(lines[i], fence[1]); i++)
        code.push(lines[i]);
      i++;
      const [, language] = fence[2].match(/^([\w+#-]+)/) || [];
      add(
        `<pre${
          language ? ` class="language-${escapeHtml(language)}"` : ""
        }><code>${escapeHtml(code.join("\n"))}</code></pre>`
      );
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,6})(?:\s+(.*))?$/);
    if (heading) {
      const level = heading[1].length;
      const text = (heading[2] || "").trimEnd().replace(/(^|\s)#+$/, "");
      i++;
      add(`<h${level}>${inline(text.trim())}</h${level}>`);
      continue;
    }

    if (isRule(line)) {
      i++;
      add("<hr>");
      continue;
    }

    if (mayNest && isQuote(line)) {
      const quoted: string[] = [];
      for (; i < lines.length && isQuote(lines[i]); i++)
        quoted.push(lines[i].replace(/^\s{0,3}> ?/, ""));
      add(`<blockquote>${inside(quoted) || "<p></p>"}</blockquote>`);
      continue;
    }

    if (line.includes("|") && isDelimiterRow(lines[i + 1])) {
      const rows = [cells(line)];
      for (i += 2; i < lines.length && lines[i].includes("|"); i++)
        rows.push(cells(lines[i]));
      add(table(rows));
      continue;
    }

    const first = mayNest && line.match(ITEM);
    if (first) {
      const items: string[] = [];
      const indent = first[1].length;
      for (; i < lines.length; i++) {
        const next = lines[i];
        if (!next.trim()) {
          // an empty line ends a list, unless what follows goes on with it
          let after = i + 1;
          while (after < lines.length && !lines[after].trim()) after++;
          if (!(lines[after]?.search(/\S/) >= indent + 2)) {
            const item = lines[after]?.match(ITEM);
            if (item?.[1].length !== indent) break;
          }
          for (; i < after; i++) items.push("");
          i--;
          continue;
        }
        const item = next.match(ITEM);
        if (!item && !/^\s/.test(next)) break;
        if (item && item[1].length < indent) break;
        // a numbered list after a bulleted one is another list
        if (
          item &&
          item[1].length === indent &&
          isNumber(item) !== isNumber(first)
        )
          break;
        items.push(next.slice(Math.min(indent, next.search(/\S/))));
      }
      add(list(items, inside, pictures));
      continue;
    }

    const paragraph: string[] = [];
    let level = 0;
    for (; i < lines.length && lines[i].trim(); i++) {
      if (paragraph.length) {
        const under = lines[i].match(/^\s{0,3}(=+|-+)\s*$/);
        if (under) {
          level = under[1][0] === "=" ? 1 : 2;
          i++;
          break;
        }
        if (startsBlock(lines[i], lines[i + 1], mayNest)) break;
      }
      paragraph.push(lines[i].trim());
    }
    const text = paragraph.join("\n");
    add(
      level
        ? `<h${level}>${inline(text)}</h${level}>`
        : paragraphs(text, pictures)
    );
  }
  return result;
}

const closes = (line: string, fence: string) => {
  const end = line.trim();
  return (
    end.length >= fence.length && [...end].every((char) => char === fence[0])
  );
};
const isQuote = (line: string) => /^\s{0,3}>/.test(line);
function isRule(line: string) {
  const marks = line.replace(/\s/g, "");
  return (
    marks.length > 2 && /^(-+|\*+|_+)$/.test(marks) && !/^\s{4}/.test(line)
  );
}

/** Whether a line ends the paragraph before it, without an empty one between. */
function startsBlock(line: string, next: string | undefined, mayNest = true) {
  if (
    /^\s{0,3}#{1,6}\s/.test(line) ||
    FENCE.test(line) ||
    isRule(line) ||
    (line.includes("|") && isDelimiterRow(next))
  )
    return true;
  if (!mayNest) return false;
  const item = line.match(ITEM);
  // "1984. It was a good year." at the start of a line is no list
  return (
    isQuote(line) ||
    (!!item?.[3] && (!isNumber(item) || parseInt(item[2]) === 1))
  );
}

/** Items from the same depth; what is indented under one belongs to it. */
function list(
  lines: string[],
  inside: (lines: string[]) => string,
  pictures?: Pictures
): string {
  const items: { text: string; under: string[] }[] = [];
  const first = lines[0].match(ITEM)!;
  for (const line of lines) {
    const item = line.match(ITEM);
    if (item && !item[1].length) items.push({ text: item[3] || "", under: [] });
    else items[items.length - 1].under.push(line);
  }
  const isTasks = items.every((item) => TASK.test(item.text));
  const body = items.map(({ text, under }) => {
    const [, mark, rest] = (isTasks && text.match(TASK)) || [];
    // what goes on right below belongs to the item's own paragraph
    const own = [isTasks ? rest || "" : text];
    let more = 0;
    while (
      under[more]?.trim() &&
      !startsBlock(under[more].trim(), under[more + 1])
    )
      own.push(under[more++].trim());
    under.splice(0, more);
    const [head] = own;
    // code or a heading in the item's own line
    const starts =
      !isTasks && (FENCE.test(head) || /^#{1,6}\s/.test(head) || isQuote(head));
    const content = starts
      ? inside([...own, ...dedent(under)])
      : (paragraphs(own.join("\n"), pictures) || "<p></p>") +
        inside(dedent(under));
    if (!isTasks) return `<li>${content}</li>`;
    const checked = mark === " " ? "" : " checked";
    return `<li class="simple-checklist--item${checked}">${content}</li>`;
  });
  if (isTasks) return `<ul class="simple-checklist">${body.join("")}</ul>`;
  if (!isNumber(first)) return `<ul>${body.join("")}</ul>`;
  const start = parseInt(first[2]);
  return `<ol${start === 1 ? "" : ` start="${start}"`}>${body.join("")}</ol>`;
}

function dedent(lines: string[]) {
  const depth = lines.reduce(
    (least, line) => (line.trim() ? Math.min(least, line.search(/\S/)) : least),
    Infinity
  );
  return lines.map((line) => line.slice(depth));
}

function cells(row: string) {
  const found: string[] = [];
  let cell = "";
  const text = row.trim().replace(/^\|/, "");
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\" && i + 1 < text.length) {
      // "\|" is a bar in the cell; any other escape is for later
      cell += text[++i] === "|" ? "|" : `\\${text[i]}`;
    } else if (text[i] === "|") {
      found.push(cell.trim());
      cell = "";
    } else cell += text[i];
  }
  if (cell.trim() || !found.length) found.push(cell.trim());
  return found;
}

const isDelimiterRow = (line = "") =>
  line.includes("-") && cells(line).every((cell) => /^:?-+:?$/.test(cell));

function table([head, ...rows]: string[][]) {
  const row = (tag: string, values: string[]) =>
    `<tr>${head
      .map((_, i) => `<${tag}><p>${inline(values[i] || "")}</p></${tag}>`)
      .join("")}</tr>`;
  return `<table><tbody>${row("th", head)}${rows
    .map((values) => row("td", values))
    .join("")}</tbody></table>`;
}

const PICTURE = /!\[([^\]\n]*)\]\(<?([^()<>\s]+)>?\)/g;

/** A paragraph, or more: pictures given with the text stand between its parts. */
function paragraphs(text: string, pictures?: Pictures) {
  let html = "";
  let at = 0;
  const paragraph = (part: string) => {
    if (part.trim()) html += `<p>${inline(part.trim())}</p>`;
  };
  if (pictures?.size)
    for (const match of text.matchAll(PICTURE)) {
      const src = pictures.get(match[2]);
      if (!src) continue;
      paragraph(text.slice(at, match.index));
      const name = escapeHtml(match[2]);
      const alt = escapeHtml(match[1] || match[2]);
      const [, mime] = src.match(/^data:([\w/+.-]+);/) || [];
      html += `<img src="${src}" alt="${alt}" data-filename="${name}" data-mime="${mime}">`;
      at = match.index! + match[0].length;
    }
  paragraph(text.slice(at));
  return html;
}
