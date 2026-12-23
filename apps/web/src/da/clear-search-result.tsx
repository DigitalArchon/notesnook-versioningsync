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

import { HighlightedResult } from "@notesnook/core";
import { Box, Button, Flex, Text } from "@theme-ui/components";
import { useState } from "react";
import ListItem from "../components/list-item";
import { ChevronDown, ChevronRight } from "../components/icons";
import { Match, menuItems } from "../components/search-result";
import { useEditorStore } from "../stores/editor-store";
import { useStore as useNoteStore } from "../stores/note-store";
import { clearTitle } from "./clear-lists";

/** How many matches a note shows before "Show more". */
const FIRST_MATCHES = 3;

const highlight = {
  ".match": {
    bg: "accent-secondary",
    color: "accentForeground-secondary",
    borderRadius: "2px"
  }
};

/**
 * "Clearer search results" (DA Config): each note found is a block of its own,
 * with a large title, its matches indented under it behind a coloured rule, and
 * a line before the next note. It opens notes and shows menus as upstream's
 * SearchResult does.
 */
export function ClearSearchResult({ item }: { item: HighlightedResult }) {
  const isOpened = useEditorStore((store) => store.isNoteOpen(item.id));
  const isCompact = useNoteStore((store) => store.viewMode === "compact");
  const [isExpanded, setIsExpanded] = useState(true);
  const [showAll, setShowAll] = useState(false);

  if (!item.title.length && !item.content.length) return null;

  const isExpandable = item.content.length > 0 && !isCompact;
  const shown = showAll ? item.content : item.content.slice(0, FIRST_MATCHES);
  const total = countMatches(item.content);
  const hidden = total - countMatches(shown);

  const open = (options: { openInNewTab?: boolean; matchId?: string } = {}) =>
    useEditorStore.getState().openSession(item.id, {
      rawContent: item.rawContent,
      rawContentDate: item.rawContentDate,
      activeSearchResultId: options.matchId,
      ...(options.openInNewTab ? { openInNewTab: true } : { force: true })
    });

  return (
    <Box
      sx={{
        borderBottom: "1px solid var(--separator)",
        py: isCompact ? "2px" : "10px"
      }}
    >
      <ListItem
        isPlain
        isFocused={isOpened}
        item={item}
        menuItems={menuItems}
        onClick={() => open()}
        onMiddleClick={() => open({ openInNewTab: true })}
        title={
          <Flex sx={{ alignItems: "flex-start", gap: 1 }}>
            {isExpandable && (
              <Button
                variant="secondary"
                title={isExpanded ? "Hide the matches" : "Show the matches"}
                sx={{ bg: "transparent", p: 0, mt: "2px", flexShrink: 0 }}
                onClick={(e) => {
                  e.stopPropagation();
                  setIsExpanded((s) => !s);
                }}
              >
                {isExpanded ? (
                  <ChevronDown size={16} color="icon" />
                ) : (
                  <ChevronRight size={16} color="icon" />
                )}
              </Button>
            )}
            <Text
              color={isOpened ? "heading-selected" : "heading"}
              sx={{ flex: 1, ...clearTitle(isCompact), ...highlight }}
            >
              {item.title.map((match) => (
                <Match key={match.id} match={match} />
              ))}
            </Text>
            {total > 0 && (
              <Text variant="subBody" sx={{ flexShrink: 0, mt: "4px" }}>
                {total === 1 ? "1 match" : `${total} matches`}
              </Text>
            )}
          </Flex>
        }
        sx={{ px: "8px", pr: "10px" }}
      />
      {isExpandable && isExpanded && (
        <Flex
          sx={{ flexDirection: "column", gap: "8px", mt: 1, ml: 30, mr: 10 }}
        >
          {shown.map((matches) => (
            <ListItem
              key={matches[0].id}
              isPlain
              isFocused={false}
              item={item}
              menuItems={menuItems}
              onClick={() => open({ matchId: matches[0].id })}
              onMiddleClick={() =>
                open({ matchId: matches[0].id, openInNewTab: true })
              }
              title={
                <Text
                  variant="body"
                  color="paragraph"
                  sx={{
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                    lineHeight: 1.5,
                    display: "block",
                    ...highlight
                  }}
                >
                  {matches.map((match) => (
                    <Match key={match.id} match={match} />
                  ))}
                </Text>
              }
              sx={{ borderLeft: "2px solid var(--accent)", pl: 2, py: "2px" }}
            />
          ))}
          {(hidden > 0 || showAll) && item.content.length > FIRST_MATCHES && (
            <Button
              variant="anchor"
              sx={{ alignSelf: "flex-start", pl: 2 }}
              onClick={() => setShowAll((s) => !s)}
            >
              {showAll ? "Show fewer" : `Show ${hidden} more`}
            </Button>
          )}
        </Flex>
      )}
    </Box>
  );
}

const countMatches = (content: HighlightedResult["content"]) =>
  content.reduce((count, matches) => count + matches.length, 0);
