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

import { create } from "zustand";
import Config from "../utils/config";

/**
 * The switches in DA Config. Each is off until the user turns it on, and with
 * all of them off the app looks and works as Notesnook does: code that acts on
 * a switch does nothing, and changes nothing on screen, while it is off.
 */
const DEFAULTS = {
  clearLists: false,
  clearSearch: false,
  fullerHistory: false,
  syncHistory: false,
  syncAIAccess: false,
  widenWithoutAsking: false
};

export type DAFeatures = typeof DEFAULTS;

const STORAGE_KEY = "da:features";

export const useDAFeatures = create<DAFeatures>(() => ({
  ...DEFAULTS,
  ...Config.get<Partial<DAFeatures>>(STORAGE_KEY, {})
}));

export function setDAFeature<K extends keyof DAFeatures>(
  key: K,
  value: DAFeatures[K]
) {
  useDAFeatures.setState({ [key]: value } as Pick<DAFeatures, K>);
  Config.set(STORAGE_KEY, useDAFeatures.getState());
}
