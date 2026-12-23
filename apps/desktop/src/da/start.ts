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

import { KEYRING_ONLY } from "./fork";

/**
 * What the program runs first. Started by the app to ask the keyring (see
 * keyring.ts), it does only that, and none of the rest is loaded.
 */
if (process.argv.includes(KEYRING_ONLY)) require("./keyring-helper");
else require("../main");
