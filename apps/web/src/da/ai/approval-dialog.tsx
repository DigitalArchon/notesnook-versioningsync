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

import { DiffLine, ProposedChange, diffLines } from "@notesnook/core";
import { Box, Flex, Text } from "@theme-ui/components";
import { useEffect, useMemo, useState } from "react";
import { BaseDialogProps, DialogManager } from "../../common/dialog-manager";
import Dialog from "../../components/dialog";

/** The window may come up while the user types elsewhere: no key may allow. */
const BEFORE_ALLOW = 1000;

const tint = (color: string) => `color-mix(in srgb, ${color} 14%, transparent)`;
const LOOKS: Record<DiffLine["kind"], { sign: string; sx: object }> = {
  same: { sign: "", sx: { color: "paragraph-secondary" } },
  added: { sign: "+", sx: { color: "paragraph", bg: tint("var(--accent)") } },
  removed: {
    sign: "−",
    sx: { color: "paragraph", bg: tint("var(--accent-error)") }
  },
  skipped: {
    sign: "",
    sx: { color: "paragraph-secondary", fontStyle: "italic", py: 1 }
  }
};

type ApprovalDialogProps = BaseDialogProps<boolean> & {
  tool: string;
  change: ProposedChange;
  until: number;
};

export const ApprovalDialog = DialogManager.register(function ApprovalDialog({
  tool,
  change,
  until,
  onClose
}: ApprovalDialogProps) {
  const [now, setNow] = useState(Date.now());
  const [openedAt] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  useEffect(() => {
    if (!left) onClose(false);
  }, [left, onClose]);

  const lines = useMemo(
    () => diffLines(change.before, change.after),
    [change.before, change.after]
  );
  const what = {
    create: `make a new note${
      change.notebook ? ` in "${change.notebook}"` : ""
    }`,
    append: "add to a note",
    update: "change a note"
  }[change.kind];

  return (
    <Dialog
      testId="ai-approval-dialog"
      isOpen={true}
      width={640}
      title={`${tool} wants to ${what}`}
      description={
        change.previousTitle === undefined
          ? change.title
          : `Its title "${change.previousTitle}" becomes "${change.title}"`
      }
      onClose={() => onClose(false)}
      negativeButton={{
        text: `Refuse (${left})`,
        onClick: () => onClose(false)
      }}
      positiveButton={{
        text: "Allow",
        disabled: now - openedAt < BEFORE_ALLOW,
        onClick: () => onClose(true)
      }}
    >
      {change.kind !== "create" && (
        <Text as="div" variant="subBody" sx={{ mb: 1 }}>
          What is there now stays in the note&apos;s version history.
        </Text>
      )}
      <Box
        data-test-id="ai-approval-change"
        sx={{
          border: "1px solid",
          borderColor: "border",
          borderRadius: "default",
          overflow: "hidden"
        }}
      >
        {lines.map(({ kind, text }, at) => (
          <Flex key={at} sx={{ px: 1, ...LOOKS[kind].sx }}>
            <Text
              variant="body"
              sx={{ width: 16, flexShrink: 0, color: "inherit" }}
            >
              {LOOKS[kind].sign}
            </Text>
            <Text
              variant="body"
              data-kind={kind}
              sx={{
                flex: 1,
                color: "inherit",
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                minHeight: "1.5em",
                userSelect: "text"
              }}
            >
              {text}
            </Text>
          </Flex>
        ))}
      </Box>
    </Dialog>
  );
});
