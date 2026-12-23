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

import { ContentItem, SessionContentItem } from "../types.js";
import { isCipher } from "../utils/crypto.js";

type Data = ContentItem["data"];

/** How far on to look for a word that was still being typed. */
const NEARBY = 100;

/** The same text, or encrypted, the very same encrypted text. */
export function sameData(a: Data, b: Data) {
  if (isCipher(a) || isCipher(b))
    return isCipher(a) && isCipher(b) && a.cipher === b.cipher;
  return withoutBlockIds(a) === withoutBlockIds(b);
}

/**
 * Whether `after` is `before` with nothing taken away, as a text is some time
 * later when someone goes on typing. One word may have grown: the one that was
 * being typed.
 */
export function isOnlyAddedTo(before: string, after: string) {
  const [a, b] = [parts(before), parts(after)];
  // ends[i]: where in b the first i parts of a have all been found
  const ends = [0];
  for (let i = 0, j = 0; i < a.length; i++) {
    while (j < b.length && b[j] !== a[i]) j++;
    if (j === b.length) break;
    ends.push(++j);
  }
  if (ends.length > a.length) return true;

  // start: from where in b all parts of a after the i-th can be found
  let start = b.length;
  for (let i = a.length - 1; i >= 0; i--) {
    if (
      i < ends.length &&
      b
        .slice(ends[i], Math.min(start, ends[i] + NEARBY))
        .some((part) => part.startsWith(a[i]))
    )
      return true;
    while (start > 0 && b[start - 1] !== a[i]) start--;
    if (start === 0) return false;
    start--;
  }
  return false;
}

/** Its tags, words and signs. Spaces don't count. */
function parts(html: string) {
  return (
    withoutBlockIds(html).match(
      /<[^>]*>|[\p{L}\p{M}\p{N}]+|[^\s\p{L}\p{M}\p{N}]/gu
    ) || []
  );
}

/** Core gives paragraphs IDs as it stores a note, but not in its versions. */
export function withoutBlockIds(html: string) {
  return html.replace(/ data-block-id="[^"]*"/g, "");
}

/** Encrypted content is stored as JSON. */
export function parse(
  data: SessionContentItem["data"] | string | null | undefined
) {
  if (typeof data !== "string" || !data.startsWith("{")) return data;
  try {
    return JSON.parse(data) as Data;
  } catch {
    return data;
  }
}
