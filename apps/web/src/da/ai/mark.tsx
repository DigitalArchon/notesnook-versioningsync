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

import { AccessLevel } from "@notesnook/core";
import { Flex } from "@theme-ui/components";
import { useEffect, useState } from "react";
import { Edit, Robot } from "../../components/icons";
import { useAIAccess, widestLevel } from "./access";

/** Shows which notes AI tools can read, and which they can change. */
export function AIAccessMark({ noteId }: { noteId: string }) {
  const isOn = useAIAccess((state) => state.isOn);
  return isOn ? <Mark noteId={noteId} /> : null;
}

function Mark({ noteId }: { noteId: string }) {
  const version = useAIAccess((state) => state.version);
  const [level, setLevel] = useState<AccessLevel>("none");
  useEffect(() => {
    let isShown = true;
    widestLevel(noteId).then((level) => isShown && setLevel(level));
    return () => void (isShown = false);
  }, [noteId, version]);

  if (level === "none") return null;
  return (
    <Flex
      data-test-id={`ai-can-${level}`}
      title={
        level === "write"
          ? "AI tools can read and change this note"
          : "AI tools can read this note"
      }
      sx={{ alignItems: "center" }}
    >
      <Robot size={14} />
      {level === "write" && <Edit size={11} />}
    </Flex>
  );
}
