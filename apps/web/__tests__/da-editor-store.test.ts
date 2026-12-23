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

import { beforeEach, expect, test, vi } from "vitest";

const fake = vi.hoisted(() => ({
  /** Saving waits for this. */
  writing: undefined as Promise<void> | undefined,
  saved: [] as {
    id?: string;
    title?: string;
    pinned?: boolean;
    text?: string;
  }[],
  note: { id: "note", contentId: "content", title: "Title", type: "note" },
  events: new Map<string, () => void>(),
  /** What was typed when the vault was locked. */
  kept: [] as string[]
}));
vi.mock("../src/common/db", () => {
  const items = new Map<string, unknown>();
  return {
    db: {
      config: () => ({
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: unknown) => void items.set(key, value),
        removeItem: (key: string) => void items.delete(key)
      }),
      notes: {
        add: async ({ id, title, pinned, content }: any) => {
          await fake.writing;
          fake.saved.push({ id, title, pinned, text: content?.data });
          return fake.note.id;
        },
        note: async () => fake.note
      },
      attachments: { ofNote: () => ({ count: async () => 0 }) },
      fs: () => ({ cancel: async () => {} }),
      vault: {
        save: async ({ content }: any) => {
          fake.kept.push(content.data);
          throw new Error("ERR_VAULT_LOCKED");
        },
        hasKeptEdit: () => true
      },
      vaults: { itemExists: async () => true },
      eventManager: {
        subscribe: (name: string, handler: () => void) => {
          fake.events.set(name, handler);
          return { unsubscribe() {} };
        }
      }
    }
  };
});
vi.mock("../src/stores/note-store", () => ({
  useStore: { getState: () => ({ refresh() {}, context: undefined }) }
}));
vi.mock("../src/stores/app-store", () => ({
  store: { get: () => ({ isSyncing: () => false }) }
}));
vi.mock("../src/stores/setting-store", () => ({
  useStore: { getState: () => ({ hideNoteTitle: true }), subscribe() {} }
}));
vi.mock("../src/utils/logger", () => ({
  logger: { debug() {}, info() {}, warn() {}, error: console.error }
}));
vi.mock("../src/utils/dom", () => ({ setDocumentTitle() {} }));
vi.mock("../src/utils/toast", () => ({ showToast: vi.fn() }));
vi.mock("../src/common/vault", () => ({ default: {} }));
vi.mock("../src/common/app-events", () => ({
  AppEventManager: { publish() {}, subscribe() {} },
  AppEvents: {}
}));
vi.mock("../src/components/editor/manager", () => ({
  useEditorManager: {
    getState: () => ({
      getEditor: () => ({ editor: { getContent: () => "typed" } })
    })
  }
}));
import { EVENTS } from "@notesnook/core";
import { showToast } from "../src/utils/toast";
import {
  SaveState,
  aboutToSave,
  useEditorStore
} from "../src/stores/editor-store";

beforeEach(() => {
  fake.saved = [];
  fake.kept = [];
  fake.writing = undefined;
  aboutToSave.clear();
  vi.mocked(showToast).mockClear();
});

/** A tab with a very large note, which is saved only now and then. */
const openLargeNote = (locked = false) => openNote(locked, SaveState.NotSaved);

function openNote(locked: boolean, saveState: SaveState) {
  const store = useEditorStore.getState();
  const tabId = store.addTab();
  const id = `session-${tabId}`;
  useEditorStore.setState((state) => {
    state.sessions.push({
      type: "default",
      id,
      tabId,
      note: { ...fake.note },
      locked,
      saveState,
      sessionId: String(Date.now()),
      attachmentsLength: 0
    } as any);
    state.tabs.find((tab) => tab.id === tabId)!.sessionId = id;
  });
  return { store, tabId, id };
}

test.each(["nothing", "a new title", "a pin"])(
  "what was typed in a large note is saved as its tab closes while %s is being saved",
  async (what) => {
    const { store, tabId, id } = openLargeNote();
    let written = () => {};
    fake.writing = new Promise((resolve) => (written = resolve));
    const saving =
      what === "a new title"
        ? store.setTitle(id, "New")
        : what === "a pin"
        ? store.toggle(id, "pinned", true)
        : undefined;
    await new Promise((resolve) => setTimeout(resolve));
    store.closeTabs(tabId);
    written();
    await saving;
    await vi.waitFor(() =>
      expect(fake.saved.map((note) => note.text)).toContain("typed")
    );
    expect(fake.saved).toHaveLength(saving ? 2 : 1);
  }
);

test("what was typed in a large note waits for the vault to be unlocked, if that locks", async () => {
  const { store, id } = openLargeNote(true);
  await store.init();
  fake.events.get(EVENTS.vaultLocked)!();
  await vi.waitFor(() => expect(fake.kept).toEqual(["typed"]));
  expect(store.getSession(id)?.type).toBe("locked");
  await vi.waitFor(() =>
    expect(showToast).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("saved once you unlock")
    )
  );
  expect(fake.saved).toEqual([]);
});

test("what was typed a moment before the tab closes is saved, and once", async () => {
  const { store, tabId, id } = openNote(false, SaveState.Saved);
  aboutToSave.add(id);
  store.closeTabs(tabId);
  await vi.waitFor(() => expect(fake.saved).toMatchObject([{ text: "typed" }]));
  // which the editor's timer goes by
  expect(aboutToSave.has(id)).toBe(false);
});

test("what was typed a moment before the vault locks is kept", async () => {
  const { store, id } = openNote(true, SaveState.Saved);
  await store.init();
  aboutToSave.add(id);
  fake.events.get(EVENTS.vaultLocked)!();
  await vi.waitFor(() => expect(fake.kept).toEqual(["typed"]));
  expect(store.getSession(id)?.type).toBe("locked");
});

test("nothing is saved when nothing was typed", async () => {
  const { store, tabId } = openNote(false, SaveState.Saved);
  store.closeTabs(tabId);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fake.saved).toEqual([]);
});

/** A tab with a note that isn't in the database yet. */
function openNewNote() {
  const store = useEditorStore.getState();
  const tabId = store.addTab();
  const id = store.tabs
    .concat(useEditorStore.getState().tabs)
    .find((tab) => tab.id === tabId)!.sessionId;
  return { store, tabId, id };
}

test("the text of a new note is saved when its tab closes at once, as one note", async () => {
  const { store, tabId, id } = openNewNote();
  expect(store.getSession(id)?.type).toBe("new");
  let written = () => {};
  fake.writing = new Promise((resolve) => (written = resolve));
  // the first save is still going on as more is typed and the tab closes
  const saving = store.saveSessionContent(id, false, {
    type: "tiptap",
    data: "typ"
  });
  await new Promise((resolve) => setTimeout(resolve));
  aboutToSave.add(id);
  store.closeTabs(tabId);
  written();
  await saving;
  await vi.waitFor(() => expect(fake.saved).toHaveLength(2));
  expect(fake.saved).toMatchObject([
    { id: undefined, text: "typ" },
    { id: fake.note.id, text: "typed" }
  ]);
});

test("closing the tab of a new note that is empty saves nothing", async () => {
  const { store, tabId } = openNewNote();
  store.closeTabs(tabId);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fake.saved).toEqual([]);
});
