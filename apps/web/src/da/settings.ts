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

import { Extension } from "../components/icons";
import {
  SectionGroup,
  Setting,
  SettingsGroup
} from "../dialogs/settings/types";
import { AIToolsSettings } from "./ai/settings";
import { TorSettings, isThroughTor } from "./tor/settings";
import { DAFeatures, setDAFeature, useDAFeatures } from "./features";
import { FORK_NOTICE, FORK_REPO_URL } from "./fork";
import {
  chooseHistoryFolder,
  describeHistorySync,
  renameComputer,
  syncHistoryNow,
  useHistorySync
} from "./history-sync";

// DA Config strings are English only for now: they live here, not in
// @notesnook/intl, so that rebasing onto upstream never touches its catalogs.

export const DASectionGroup: SectionGroup = {
  key: "da",
  title: "Unofficial fork",
  sections: [{ key: "da-config", title: "DA Config", icon: Extension }]
};

const openForkPage = {
  type: "button" as const,
  action: () => void window.open(FORK_REPO_URL, "_blank"),
  title: "Open the fork's page",
  variant: "secondary" as const
};

type Switches = {
  [K in keyof DAFeatures]: DAFeatures[K] extends boolean ? K : never;
}[keyof DAFeatures];

/** A setting with a switch for one of the fork's features. */
const feature = (
  key: Switches,
  title: string,
  description: string
): Setting => ({
  key: `da-${key}`,
  keywords: ["da config"],
  title,
  description,
  onStateChange: (listener) => useDAFeatures.subscribe(listener),
  components: [
    {
      type: "toggle",
      isToggled: () => useDAFeatures.getState()[key],
      toggle: () => setDAFeature(key, !useDAFeatures.getState()[key])
    }
  ]
});

export const DAConfigSettings: SettingsGroup[] = [
  {
    key: "da-fork",
    section: "da-config",
    header: "Unofficial fork",
    settings: [
      {
        key: "da-fork-notice",
        keywords: ["fork", "unofficial", "da config", "digital archon"],
        title: "An unofficial fork of Notesnook",
        description: FORK_NOTICE,
        components: [openForkPage]
      }
    ]
  },
  {
    key: "da-features",
    section: "da-config",
    header: "Features",
    settings: [
      {
        key: "da-features-notice",
        title: "Everything here is optional",
        description:
          "Clearer lists and search results are on from the start. The others " +
          "are off until you turn them on. With every switch off, the app " +
          "works as Notesnook does, apart from the differences listed on the " +
          "fork's page.",
        components: []
      },
      feature(
        "clearLists",
        "Clearer lists",
        "In every list, large bold titles that wrap instead of being cut " +
          "off, a two-line preview in a muted colour, and a line between items."
      ),
      feature(
        "clearSearch",
        "Clearer search results",
        "Each note found stands on its own, with a large title and how many " +
          "matches it has. The matches are indented under it, three at first."
      ),
      feature(
        "fullerHistory",
        "Fuller version history",
        [
          "Notesnook keeps versions only of what you type on this computer. " +
            "With this on, an edit from your phone or another device is kept " +
            'as well when it syncs here, marked "received".',
          "It works on its own, from the moment you turn it on. What it keeps " +
            "stays on this computer, unless you also sync version history " +
            "below. As for what you type here, there is one version for every " +
            "five minutes of editing. Edits made while this computer was off " +
            "usually arrive as one.",
          "Locking a note on another device removes its readable versions " +
            "here, and deleting it permanently clears its history. Locked " +
            "versions still open after you change the vault password."
        ].join("\n")
      ),
      {
        ...feature(
          "syncHistory",
          "Sync version history between your computers",
          [
            "Notesnook keeps versions only on the computer they were made on. " +
              "This keeps them the same on all of yours, through a folder a " +
              "sync tool shares between them (DA Drive, Syncthing, Dropbox, " +
              "Google Drive, a network share), or directly through Tor. Turn " +
              "it on for each of them.",
            "Edits from your phone are included only with Fuller version " +
              "history on as well.",
            "Versions are encrypted with your account's key first, and never " +
              "go to Notesnook's server. Local-only notes stay on this " +
              "computer. Disabling sync on this device pauses history sync too."
          ].join("\n")
        ),
        isHidden: () => !IS_DESKTOP_APP
      },
      ...TorSettings,
      {
        key: "da-history-folder",
        title: "Folder for version history",
        description: () => {
          const status = useHistorySync.getState();
          return [status.folder, describeHistorySync(status)]
            .filter(Boolean)
            .join("\n");
        },
        isHidden: () => !useDAFeatures.getState().syncHistory || isThroughTor(),
        onStateChange: (listener) => {
          const stop = [
            useHistorySync.subscribe(listener),
            useDAFeatures.subscribe(listener)
          ];
          return () => stop.forEach((unsubscribe) => unsubscribe());
        },
        components: () => {
          const { folder, isRunning } = useHistorySync.getState();
          return [
            {
              type: "button",
              title: folder ? "Change…" : "Choose…",
              action: chooseHistoryFolder,
              variant: "secondary"
            },
            ...(folder
              ? [
                  {
                    type: "button" as const,
                    title: isRunning ? "Syncing…" : "Sync now",
                    action: syncHistoryNow,
                    variant: "secondary" as const
                  }
                ]
              : [])
          ];
        }
      },
      {
        key: "da-computer-name",
        title: "This computer's name",
        description: "Shown beside its versions on your other computers.",
        // the box keeps what it is first shown with, so not before that is known
        isHidden: () =>
          !useDAFeatures.getState().syncHistory ||
          !useHistorySync.getState().computer,
        onStateChange: (listener) => {
          const stop = [
            useDAFeatures.subscribe(listener),
            useHistorySync.subscribe(listener)
          ];
          return () => stop.forEach((unsubscribe) => unsubscribe());
        },
        components: [
          {
            type: "input",
            inputType: "text",
            defaultValue: () => useHistorySync.getState().computer?.name || "",
            onChange: renameComputer
          }
        ]
      }
    ]
  },
  AIToolsSettings
];

export const DAAboutSettings: SettingsGroup[] = [
  {
    key: "da-fork-about",
    section: "about",
    header: "Unofficial fork",
    settings: [
      {
        key: "da-fork-about-notice",
        title: "An unofficial fork of Notesnook",
        description: FORK_NOTICE,
        components: [openForkPage]
      }
    ]
  }
];

export const DASupportSettings: SettingsGroup[] = [
  {
    key: "da-fork-support",
    section: "support",
    header: "This fork",
    settings: [
      {
        key: "da-fork-report",
        title: "Report a problem with this fork",
        description:
          "Problems with this build, or with any DA Config feature, go to the " +
          "fork's issue tracker on GitHub, not to Notesnook. Problems with " +
          "your Notesnook account or its sync can still go to Notesnook's " +
          "support, below.",
        components: [
          {
            type: "button",
            action: () => void window.open(`${FORK_REPO_URL}/issues`, "_blank"),
            title: "Open the issue tracker",
            variant: "secondary"
          }
        ]
      }
    ]
  }
];
