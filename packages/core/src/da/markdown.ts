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

/**
 * Markdown to the HTML Notesnook's editor stores, for text that comes from AI
 * tools. All HTML in it is escaped and shown as text, links only go where a
 * link should, and pictures become links: nothing in a tool's answer can run
 * or load anything.
 */
export function markdownToHtml(markdown: string): string {
  return blocks(markdown.replace(/\r\n?/g, "\n").split("\n"));
}

const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const isNumber = (item: RegExpMatchArray) => /\d/.test(item[2]);
const TASK = /^\[([ xX])\]\s+(.*)$/;

function blocks(lines: string[]): string {
  let html = "";
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w+#-]*)/);
    if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++)
        code.push(lines[i]);
      i++;
      const language = fence[2] ? ` class="language-${escape(fence[2])}"` : "";
      html += `<pre${language}><code>${escape(code.join("\n"))}</code></pre>`;
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      html += `<h${level}>${inline(heading[2])}</h${level}>`;
      i++;
      continue;
    }

    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      html += "<hr>";
      i++;
      continue;
    }

    if (/^\s{0,3}>/.test(line)) {
      const quoted: string[] = [];
      for (; i < lines.length && /^\s{0,3}>/.test(lines[i]); i++)
        quoted.push(lines[i].replace(/^\s{0,3}> ?/, ""));
      html += `<blockquote>${blocks(quoted)}</blockquote>`;
      continue;
    }

    if (line.includes("|") && isDelimiterRow(lines[i + 1])) {
      const rows = [cells(line)];
      for (i += 2; i < lines.length && lines[i].includes("|"); i++)
        rows.push(cells(lines[i]));
      html += table(rows);
      continue;
    }

    if (LIST.test(line)) {
      const items: string[] = [];
      const indent = line.match(LIST)![1].length;
      const numbered = isNumber(line.match(LIST)!);
      for (; i < lines.length; i++) {
        const next = lines[i];
        if (!next.trim()) {
          // an empty line ends a list, unless the next goes on with it
          const after = lines[i + 1] || "";
          if (!LIST.test(after) && !/^\s{2,}\S/.test(after)) break;
          continue;
        }
        const item = next.match(LIST);
        if (!item && !/^\s/.test(next)) break;
        if (item && item[1].length < indent) break;
        // a numbered list after a bulleted one is another list
        if (item && item[1].length === indent && isNumber(item) !== numbered)
          break;
        items.push(next.slice(indent));
      }
      html += list(items);
      continue;
    }

    const paragraph: string[] = [];
    for (; i < lines.length && lines[i].trim(); i++) {
      if (paragraph.length && startsBlock(lines[i])) break;
      paragraph.push(lines[i].trim());
    }
    html += `<p>${paragraph.map(inline).join("<br>")}</p>`;
  }
  return html;
}

const startsBlock = (line: string) =>
  LIST.test(line) || /^\s{0,3}(#{1,6}\s|>|`{3}|~{3})/.test(line);

/** Items from the same depth; what is indented under one belongs to it. */
function list(lines: string[]): string {
  const items: { text: string; under: string[] }[] = [];
  const first = lines[0].match(LIST)!;
  const isOrdered = isNumber(first);
  for (const line of lines) {
    const item = line.match(LIST);
    if (item && !item[1].length) items.push({ text: item[3], under: [] });
    else items[items.length - 1]?.under.push(line.replace(/^( {1,4}|\t)/, ""));
  }
  const isTasks = items.every((item) => TASK.test(item.text));
  const body = items.map(({ text, under }) => {
    const nested = under.length ? blocks(dedent(under)) : "";
    if (!isTasks) return `<li><p>${inline(text)}</p>${nested}</li>`;
    const [, mark, rest] = text.match(TASK)!;
    const checked = mark === " " ? "" : " checked";
    return `<li class="simple-checklist--item${checked}"><p>${inline(
      rest
    )}</p>${nested}</li>`;
  });
  if (isTasks) return `<ul class="simple-checklist">${body.join("")}</ul>`;
  const tag = isOrdered ? "ol" : "ul";
  return `<${tag}>${body.join("")}</${tag}>`;
}

function dedent(lines: string[]) {
  const depth = Math.min(
    ...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length)
  );
  return lines.map((line) => line.slice(depth));
}

const isDelimiterRow = (line = "") =>
  line.includes("-") &&
  /^\s*\|?(\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/.test(line);

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));

function table([head, ...rows]: string[][]) {
  const row = (tag: string, values: string[]) =>
    `<tr>${head
      .map((_, i) => `<${tag}><p>${inline(values[i] || "")}</p></${tag}>`)
      .join("")}</tr>`;
  return `<table><tbody>${row("th", head)}${rows
    .map((values) => row("td", values))
    .join("")}</tbody></table>`;
}

function inline(text: string): string {
  // code first, and set aside: nothing in it is Markdown
  const code: string[] = [];
  let html = escape(
    text.replace(/(`+)(.+?)\1/g, (_, _ticks, content) => {
      code.push(content.trim());
      return `\u0000${code.length - 1}\u0000`;
    })
  );
  html = html
    .replace(
      /!?\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+&quot;.*?&quot;)?\s*\)/g,
      (all, label, url) =>
        isSafeLink(url)
          ? `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${
              label || url
            }</a>`
          : all
    )
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "<strong>$2</strong>")
    .replace(/(?<![\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])/g, "<em>$1</em>")
    .replace(/(?<![\w_])_(?=\S)([^_]+?)(?<=\S)_(?![\w_])/g, "<em>$1</em>")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "<s>$1</s>");
  return html.replace(
    // eslint-disable-next-line no-control-regex
    /\u0000(\d+)\u0000/g,
    (_, i) => `<code>${escape(code[+i])}</code>`
  );
}

const isSafeLink = (url: string) => /^(https?:\/\/|mailto:|nn:\/\/)/i.test(url);

function escape(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
