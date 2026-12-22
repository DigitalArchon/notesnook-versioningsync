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

import { usePromise } from "@notesnook/common";
import {
  THEME_COMPATIBILITY_VERSION,
  ThemeDefinition,
  validateTheme
} from "@notesnook/theme";
import { Button, Flex, Text } from "@theme-ui/components";
import { ThemesRouter } from "../common/themes-router";
import { useStore as useThemeStore } from "../stores/theme-store";
import Config from "../utils/config";

/**
 * Upstream asks the theme server for updates to the two themes in use at every
 * start and at every switch between dark and light, and applies whatever comes
 * back. In the fork nothing is asked until the theme store is open, and an
 * update is applied only when the user presses its button.
 */
export function ThemeUpdates() {
  const darkTheme = useThemeStore((store) => store.darkTheme);
  const lightTheme = useThemeStore((store) => store.lightTheme);

  return (
    <>
      <ThemeUpdate theme={darkTheme} />
      <ThemeUpdate theme={lightTheme} />
    </>
  );
}

function ThemeUpdate({ theme }: { theme: ThemeDefinition }) {
  const result = usePromise(() => findUpdate(theme), [theme.id, theme.version]);
  const update = result.status === "fulfilled" ? result.value : undefined;
  if (!update) return null;

  return (
    <Flex
      sx={{
        mt: 2,
        p: 2,
        gap: 2,
        alignItems: "center",
        justifyContent: "space-between",
        border: "1px solid var(--border)",
        borderRadius: "default"
      }}
    >
      <Flex sx={{ flexDirection: "column" }}>
        <Text variant="subtitle">Theme update available</Text>
        <Text variant="body">
          {theme.name}: version {theme.version} to {update.version}, by{" "}
          {update.authors.map((author) => author.name).join(", ")}. It is not
          applied unless you choose to.
        </Text>
      </Flex>
      <Button
        variant="secondary"
        sx={{ flexShrink: 0 }}
        onClick={() => applyUpdate(update)}
      >
        Update theme
      </Button>
    </Flex>
  );
}

/** A newer, valid version of this same theme, if the theme server has one. */
async function findUpdate(theme: ThemeDefinition) {
  const update = await ThemesRouter.updateTheme.query({
    compatibilityVersion: THEME_COMPATIBILITY_VERSION,
    id: theme.id,
    version: theme.version
  });
  // The server answers with any version that differs from ours, older too.
  if (
    !update ||
    update.id !== theme.id ||
    update.colorScheme !== theme.colorScheme ||
    update.version <= theme.version ||
    validateTheme(update).error
  )
    return;
  return update;
}

function applyUpdate(update: ThemeDefinition) {
  const { colorScheme, setTheme } = useThemeStore.getState();
  // setTheme also switches to the theme's colour scheme, so it is only for the
  // theme on screen; the other one is stored for the next switch.
  if (update.colorScheme === colorScheme) return setTheme(update);

  Config.set(`theme:${update.colorScheme}`, update);
  useThemeStore.setState(
    update.colorScheme === "dark"
      ? { darkTheme: update }
      : { lightTheme: update }
  );
}
