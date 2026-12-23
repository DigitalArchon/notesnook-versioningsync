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

import { Button, Flex, Text } from "@theme-ui/components";
import { create } from "zustand";
import { desktop } from "../common/desktop-bridge";

/** An open keyring answers in far less. */
const SHOWN_AFTER = 3000;
const useWaiting = create(() => ({ isWaiting: false }));

/** The system's keyring may ask for its password, or be busy with another program. */
export async function fromKeyring<T>(answer: Promise<T>) {
  const timer = setTimeout(
    () => useWaiting.setState({ isWaiting: true }),
    SHOWN_AFTER
  );
  try {
    return await answer;
  } finally {
    clearTimeout(timer);
    useWaiting.setState({ isWaiting: false });
  }
}

/** Says what the start waits for: before, nothing did. */
export function KeyringWait() {
  const isWaiting = useWaiting((state) => state.isWaiting);
  if (!isWaiting) return null;
  return (
    <Flex
      role="status"
      sx={{
        position: "absolute",
        bottom: 30,
        left: 0,
        right: 0,
        mx: "auto",
        maxWidth: 520,
        p: 3,
        gap: 2,
        zIndex: 1000,
        flexDirection: "column",
        alignItems: "center",
        bg: "background",
        border: "1px solid var(--border)",
        borderRadius: "dialog"
      }}
    >
      <Text variant="subtitle">Waiting for your system's keyring</Text>
      <Text variant="body" sx={{ textAlign: "center" }}>
        It keeps the key to your notes, and hasn't answered yet. If it asks for
        its password, enter it: the question may be behind another window. If
        nothing asks, another program may be keeping it busy, such as a password
        manager or a remote desktop: close that, then start again.
      </Text>
      <Button
        variant="secondary"
        onClick={() => desktop?.integration.restart.query()}
      >
        Start again
      </Button>
    </Flex>
  );
}
