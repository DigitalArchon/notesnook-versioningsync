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

import { ThemeUIStyleObject } from "@theme-ui/css";
import { useDAFeatures } from "./features";

/**
 * "Clearer lists" (DA Config): titles that stand out and wrap, a muted preview
 * of two lines, and a line between items. Sizes and colours come from the
 * theme. Used by ListItem, and by the items that draw their own title.
 */
export const useClearLists = () => useDAFeatures((state) => state.clearLists);

export const clearTitle = (isCompact?: boolean): ThemeUIStyleObject => ({
  fontSize: isCompact ? "subtitle" : "title",
  fontWeight: "bold",
  lineHeight: 1.3,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere"
});

/** For a title made of an icon and a text side by side. */
export const clearTitleRow: ThemeUIStyleObject = {
  flex: 1,
  minWidth: 0,
  justifyContent: "flex-start",
  "& > svg, & > button": { flexShrink: 0 }
};

export const clearBody: ThemeUIStyleObject = {
  color: "paragraph-secondary",
  WebkitLineClamp: 2
};

export const clearItem = (isCompact?: boolean): ThemeUIStyleObject => ({
  height: "auto",
  minHeight: isCompact ? 32 : undefined,
  py: isCompact ? "6px" : "12px",
  pr: "10px",
  gap: isCompact ? 1 : undefined,
  mb: 0,
  borderRadius: 0,
  borderBottom: "1px solid var(--separator)"
});
