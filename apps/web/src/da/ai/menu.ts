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

import { AccessLevel, RuleKey, RuleType } from "@notesnook/core";
import { MenuItem } from "@notesnook/ui";
import { Robot } from "../../components/icons";
import { setRules, useAIAccess } from "./access";

export const LEVEL_NAMES: Record<AccessLevel, string> = {
  none: "No access",
  read: "Can read",
  write: "Can read and change"
};

const WITHOUT_A_RULE: Record<RuleType, string> = {
  note: "As its notebooks, tags and colour say",
  notebook: "As the notebook it's in says",
  tag: "No rule",
  color: "No rule"
};

/** "AI access" for a note, notebook, tag or colour, or for several at once. */
export function aiAccessMenuItem(
  type: RuleType,
  ids: string[],
  isLocked = false
): MenuItem {
  const { isOn, profiles } = useAIAccess.getState();
  const keys = ids.map((id): RuleKey => `${type}:${id}`);

  const levels = (profileId: string, rules: Record<RuleKey, AccessLevel>) =>
    [null, "none" as const, "read" as const, "write" as const].map(
      (level): MenuItem => ({
        type: "button",
        key: `ai-access-${level}`,
        title: level ? LEVEL_NAMES[level] : WITHOUT_A_RULE[type],
        isChecked: keys.every((key) => (rules[key] ?? null) === level),
        onClick: () => void setRules(profileId, keys, level)
      })
    );

  return {
    type: "button",
    key: "ai-access",
    title: isLocked ? "AI access: never, it's locked" : "AI access",
    icon: Robot.path,
    isHidden: !isOn || !profiles.length,
    isDisabled: isLocked,
    multiSelect: true,
    menu: isLocked
      ? undefined
      : {
          items:
            profiles.length === 1
              ? levels(profiles[0].id, profiles[0].rules)
              : profiles.map((profile) => ({
                  type: "button",
                  key: profile.id,
                  title: profile.name,
                  menu: { items: levels(profile.id, profile.rules) }
                }))
        }
  };
}
