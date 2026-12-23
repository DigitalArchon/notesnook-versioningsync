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

import { decodeHTML5Strict } from "entities";

/** A run of * or _ or ~, which may become emphasis. */
type Run = {
  char: string;
  count: number;
  isOpener: boolean;
  isCloser: boolean;
  /** Its length at first, for the rule of three. */
  length: number;
  /** The tags it became: those it closes, then those it opens. */
  closed: string;
  opened: string;
};
type Node = string | Run;

/** Tags without attributes that mean the same in a note. */
const TAGS: Record<string, string> = {
  b: "strong",
  strong: "strong",
  i: "em",
  em: "em",
  u: "u",
  s: "s",
  del: "s",
  sup: "sup",
  sub: "sub"
};
const PUNCTUATION = /[\p{P}\p{S}]/u;
const ESCAPABLE = /[!-/:-@[-`{-~]/;
const isSafeLink = (url: string) => /^(https?:\/\/|mailto:|nn:\/\/)/i.test(url);

/** The text of a paragraph, a heading or a cell, as HTML: CommonMark's rules. */
export function inline(text: string): string {
  const nodes: Node[] = [];
  const brackets: { at: number; from: number; isPicture: boolean }[] = [];
  const tags: { at: number; name: string }[] = [];
  const noCodeEnd = new Set<number>();
  let plain = "";
  const flush = () => {
    if (plain) nodes.push(escapeHtml(plain));
    plain = "";
  };
  /** What came after a place becomes one piece, and what was open in it is not. */
  const wrap = (at: number, html: (inner: string) => string) => {
    const inner = emphasis(nodes.splice(at + 1));
    nodes[at] = html(inner);
    while (brackets.length && brackets[brackets.length - 1].at >= at)
      brackets.pop();
    while (tags.length && tags[tags.length - 1].at >= at) tags.pop();
  };

  for (let i = 0; i < text.length; ) {
    const char = text[i];
    switch (char) {
      case "\\": {
        const next = text[i + 1];
        if (next && ESCAPABLE.test(next)) {
          plain += next;
          i += 2;
        } else {
          // at the end of a line, it means a new one, which it is anyway
          if (next !== "\n") plain += char;
          i++;
        }
        continue;
      }

      case "\n":
        plain = plain.trimEnd();
        flush();
        nodes.push("<br>");
        i++;
        while (text[i] === " ") i++;
        continue;

      case "`": {
        const count = runOf(text, i);
        const end = noCodeEnd.has(count) ? -1 : codeEnd(text, i + count, count);
        if (end < 0) {
          noCodeEnd.add(count);
          plain += char.repeat(count);
          i += count;
          continue;
        }
        let code = text.slice(i + count, end).replace(/\n/g, " ");
        if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
        flush();
        nodes.push(`<code>${escapeHtml(code)}</code>`);
        i = end + count;
        continue;
      }

      case "&": {
        const [entity] =
          text
            .slice(i, i + 34)
            .match(
              /^&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]*);/
            ) || [];
        plain += entity ? decodeHTML5Strict(entity) : char;
        i += entity?.length || 1;
        continue;
      }

      case "<": {
        const [whole, url] =
          text.slice(i, i + 2048).match(/^<([a-zA-Z]+:[^<>\s]*)>/) || [];
        if (whole && isSafeLink(url)) {
          flush();
          nodes.push(link(url, escapeHtml(url)));
          i += whole.length;
          continue;
        }
        const [tag, slash, name] =
          text.slice(i, i + 12).match(/^<(\/?)([a-zA-Z]+)\s?\/?>/) || [];
        const known = name?.toLowerCase();
        if (tag && known === "br") {
          flush();
          nodes.push("<br>");
          i += tag.length;
          if (text[i] === "\n") i++;
          continue;
        }
        if (tag && Object.keys(TAGS).includes(known)) {
          flush();
          const open = slash
            ? [...tags].reverse().find((other) => other.name === known)
            : undefined;
          if (open)
            wrap(
              open.at,
              (inner) => `<${TAGS[known]}>${inner}</${TAGS[known]}>`
            );
          else {
            if (!slash) tags.push({ at: nodes.length, name: known });
            nodes.push(escapeHtml(tag));
          }
          i += tag.length;
          continue;
        }
        break;
      }

      case "*":
      case "_":
      case "~": {
        const count = runOf(text, i);
        if (char === "~" && count !== 2) {
          plain += char.repeat(count);
          i += count;
          continue;
        }
        flush();
        nodes.push(run(text, i, count));
        i += count;
        continue;
      }

      case "!":
        if (text[i + 1] !== "[") break;
        flush();
        brackets.push({ at: nodes.length, from: i + 2, isPicture: true });
        nodes.push("![");
        i += 2;
        continue;

      case "[":
        flush();
        brackets.push({ at: nodes.length, from: i + 1, isPicture: false });
        nodes.push("[");
        i++;
        continue;

      case "]": {
        const open = brackets.pop();
        const target = open && text[i + 1] === "(" && destination(text, i + 2);
        if (!open || !target || !isSafeLink(target.url)) break;
        flush();
        const label = text.slice(open.from, i).trim();
        wrap(open.at, (inner) =>
          link(
            target.url,
            // a picture in it has become a link of its own
            label ? inner.replace(/<\/?a\b[^>]*>/g, "") : escapeHtml(target.url)
          )
        );
        // a link has no other links in it: one begun before this is only text
        if (!open.isPicture) brackets.length = 0;
        i = target.end;
        continue;
      }
    }
    plain += char;
    i++;
  }
  flush();
  return emphasis(nodes);
}

const link = (url: string, label: string) =>
  `<a href="${escapeHtml(
    url
  )}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;

function runOf(text: string, at: number) {
  let end = at;
  while (text[end] === text[at]) end++;
  return end - at;
}

/** Where a run of exactly so many backticks is, from a place on. */
function codeEnd(text: string, from: number, count: number) {
  for (let at = text.indexOf("`", from); at >= 0; ) {
    const length = runOf(text, at);
    if (length === count) return at;
    at = text.indexOf("`", at + length);
  }
  return -1;
}

/** What stands in the round brackets of a link: an address, maybe with a title. */
function destination(text: string, from: number) {
  let i = from;
  const skip = () => {
    while (text[i] === " " || text[i] === "\n") i++;
  };
  skip();
  let url = "";
  if (text[i] === "<") {
    for (i++; text[i] !== ">"; i++) {
      if (i >= text.length || text[i] === "\n" || text[i] === "<") return;
      if (text[i] === "\\" && ESCAPABLE.test(text[i + 1] || "")) i++;
      url += text[i];
    }
    i++;
  } else
    for (let open = 0; i < text.length && !/[\s<]/.test(text[i]); i++) {
      if (text[i] === "\\" && ESCAPABLE.test(text[i + 1] || "")) i++;
      else if (text[i] === "(") open++;
      else if (text[i] === ")" && !open--) break;
      url += text[i];
    }
  const before = i;
  skip();
  const quote = text[i];
  if (i > before && (quote === '"' || quote === "'")) {
    for (i++; text[i] !== quote; i++) {
      if (i >= text.length) return;
      if (text[i] === "\\") i++;
    }
    i++;
    skip();
  }
  if (text[i] !== ")") return;
  return { url: decodeHTML5Strict(url).trim(), end: i + 1 };
}

function run(text: string, at: number, count: number): Run {
  const char = text[at];
  // whole characters, those of two units too
  const before = [...text.slice(Math.max(0, at - 2), at)].pop() || " ";
  const [after = " "] = text.slice(at + count, at + count + 2);
  const isLeft =
    !/\s/.test(after) &&
    (!PUNCTUATION.test(after) || /\s/.test(before) || PUNCTUATION.test(before));
  const isRight =
    !/\s/.test(before) &&
    (!PUNCTUATION.test(before) || /\s/.test(after) || PUNCTUATION.test(after));
  const isWord = char === "_"; // file_name_x has no emphasis in it
  return {
    char,
    count,
    length: count,
    isOpener: isLeft && (!isWord || !isRight || PUNCTUATION.test(before)),
    isCloser: isRight && (!isWord || !isLeft || PUNCTUATION.test(after)),
    closed: "",
    opened: ""
  };
}

/** Pairs the runs up, and gives all of it as HTML. */
function emphasis(nodes: Node[]): string {
  const open: Run[] = [];
  /** For each kind of closer, how far down there is no opener for it. */
  const none = new Map<string, number>();
  for (const node of nodes) {
    if (typeof node === "string") continue;
    while (node.isCloser && node.count) {
      const kind = `${node.char}${node.isOpener}${node.length % 3}`;
      const bottom = none.get(kind) || 0;
      let at = open.length - 1;
      while (at >= bottom && !matches(open[at], node)) at--;
      if (at < bottom) {
        none.set(kind, open.length);
        break;
      }
      const opener = open[at];
      const isDouble = opener.count > 1 && node.count > 1;
      const tag = node.char === "~" ? "s" : isDouble ? "strong" : "em";
      opener.opened = `<${tag}>${opener.opened}`;
      node.closed += `</${tag}>`;
      opener.count -= isDouble ? 2 : 1;
      node.count -= isDouble ? 2 : 1;
      open.length = opener.count ? at + 1 : at;
      for (const [kind, bottom] of none)
        if (bottom > open.length) none.set(kind, open.length);
    }
    if (node.isOpener && node.count) open.push(node);
  }
  return nodes
    .map((node) =>
      typeof node === "string"
        ? node
        : node.closed + node.char.repeat(node.count) + node.opened
    )
    .join("");
}

const matches = (opener: Run, closer: Run) =>
  opener.char === closer.char &&
  // "a**b*c": a run that could do both only pairs up if the lengths allow
  !(
    (opener.isCloser || closer.isOpener) &&
    (opener.length + closer.length) % 3 === 0 &&
    (opener.length % 3 !== 0 || closer.length % 3 !== 0)
  );

export function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
