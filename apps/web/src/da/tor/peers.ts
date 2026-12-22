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
import { desktop } from "../../common/desktop-bridge";

export type OtherComputer = {
  id: string;
  name: string;
  lastSync?: number;
  isSyncing: boolean;
  error?: string;
};

type Peers = {
  isOn: boolean;
  tor: {
    step: "stopped" | "starting" | "connecting" | "ready" | "failed";
    progress: number;
    error?: string;
  };
  computers: OtherComputer[];
  pairing?: { code: string; isReady: boolean };
  pairingError?: string;
  lastPaired?: { name: string; at: number };
  wasRemoved: boolean;
};

const OFF: Peers = {
  isOn: false,
  tor: { step: "stopped", progress: 0 },
  computers: [],
  pairing: undefined,
  pairingError: undefined,
  lastPaired: undefined,
  wasRemoved: false
};

/** The user's other computers, reached through Tor: kept by the desktop part. */
export const usePeers = create<Peers>(() => OFF);

let subscriptions: { unsubscribe(): void }[] = [];

/** Turned on for this computer, or off: then no tor runs. */
export function followTor(
  me: { id: string; name: string } | undefined,
  onReceived: () => void
) {
  if (!desktop) return;
  if (!me) {
    if (!subscriptions.length) return;
    subscriptions.forEach((subscription) => subscription.unsubscribe());
    subscriptions = [];
    usePeers.setState(OFF);
    void desktop.da.tor.stop.mutate();
    return;
  }
  if (!subscriptions.length)
    subscriptions = [
      desktop.da.tor.state.subscribe(undefined, {
        onData: (state) => usePeers.setState({ ...OFF, ...state })
      }),
      desktop.da.tor.received.subscribe(undefined, { onData: onReceived })
    ];
  void desktop.da.tor.start.mutate({ id: me.id, name: me.name });
}

export function describeTor({ tor, computers, wasRemoved }: Peers) {
  if (wasRemoved)
    return "Another computer of yours removed this one. Add it again to go on.";
  if (!computers.length) return "No other computer yet.";
  switch (tor.step) {
    case "ready":
      return "Connected to Tor.";
    case "failed":
      return tor.error || "Tor couldn't be started.";
    case "connecting":
      return `Connecting to Tor: ${tor.progress}%`;
    default:
      return "Starting Tor…";
  }
}
