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
 * Where packs are, in whatever folder history is synced through:
 *
 *   <folder>/Notesnook DA history/v1/<account>/<computer>/<pack>
 */
export const LAYOUT = ["Notesnook DA history", "v1"];
export const ACCOUNT = /^[0-9a-f]{32}$/;
export const COMPUTER = /^[a-z0-9]{8,32}$/;
export const PACK = /^[a-z0-9]{1,16}-[0-9a-f]{24}\.nnh$/;
/** Far more than a pack ever has: one this large is no pack, and isn't read. */
export const MAX_PACK = 64 * 1024 * 1024;

/** What a write that broke off left behind. A write takes minutes at most. */
export const PART = /^\..+\.part$/;
export const PART_IS_OLD = 24 * 60 * 60_000;
