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

import { getFormattedDate } from "@notesnook/common";
import { Flex, Text } from "@theme-ui/components";
import { BaseDialogProps, DialogManager } from "../../common/dialog-manager";
import Dialog from "../../components/dialog";
import { clearAccessLog, useAIAccess } from "./access";

const MOST_TITLES = 5;

export const AILogDialog = DialogManager.register(function AILogDialog({
  onClose
}: BaseDialogProps<boolean>) {
  const log = useAIAccess((state) => state.log);
  return (
    <Dialog
      testId="ai-log-dialog"
      isOpen={true}
      width={600}
      title="What AI tools did"
      description="Which notes, not what was in them. Kept on this computer only: the last 500."
      onClose={() => onClose(false)}
      negativeButton={
        log.length
          ? { text: "Clear", onClick: () => void clearAccessLog() }
          : undefined
      }
      positiveButton={{ text: "Close", onClick: () => onClose(true) }}
    >
      {!log.length && <Text variant="body">Nothing yet.</Text>}
      {log.map(({ at, tool, action, notes }, index) => (
        <Flex
          key={index}
          sx={{
            flexDirection: "column",
            py: 1,
            borderBottom: "1px solid",
            borderColor: "separator"
          }}
        >
          <Text variant="body">
            <b>{tool}</b> {action}
            {notes.length > 0 &&
              `: ${notes
                .slice(0, MOST_TITLES)
                .map((note) => note.title)
                .join(", ")}`}
            {notes.length > MOST_TITLES &&
              ` and ${notes.length - MOST_TITLES} more`}
          </Text>
          <Text variant="subBody">{getFormattedDate(at)}</Text>
        </Flex>
      ))}
    </Dialog>
  );
});
