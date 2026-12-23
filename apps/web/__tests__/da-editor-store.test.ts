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
  hidden: true,
  toggle: undefined as undefined | ((hidden: boolean) => void),
  /** Saving waits for this. */
  writing: undefined as Promise<void> | undefined,
  fail: false,
  /** Its message, if the note's writing is refused. */
  refusal: "",
  content: { type: "tiptap", data: "prior", dateModified: 1 },
  saved: [] as {
    id?: string;
    title?: string;
    pinned?: boolean;
    text?: string;
  }[],
  note: { id: "note", contentId: "content", title: "Title", type: "note" },
  events: new Map<string, (item?: unknown) => void>(),
  lockedNotes: new Set<string>(),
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
          if (fake.fail) throw new Error("Write failed");
          if (fake.refusal) throw new Error(fake.refusal);
          if (content) fake.content = { ...fake.content, ...content };
          fake.saved.push({ id, title, pinned, text: content?.data });
          return fake.note.id;
        },
        tags: async () => [],
        note: async (id?: string) => ({ ...fake.note, id: id ?? fake.note.id }),
        exists: async () => true
      },
      attachments: { ofNote: () => ({ count: async () => 0 }) },
      fs: () => ({ cancel: async () => {} }),
      vault: {
        save: async ({ content }: any) => {
          fake.kept.push(content.data);
          throw new Error("ERR_VAULT_LOCKED");
        },
        hasKeptEdit: () => fake.kept.length > 0
      },
      settings: {
        getDefaultNotebook: () => undefined,
        getDefaultTag: () => undefined
      },
      content: { get: async () => ({ ...fake.content }) },
      relations: { to: () => ({ get: async () => [] }) },
      vaults: { itemExists: async ({ id }: any) => fake.lockedNotes.has(id) },
      eventManager: {
        subscribe: (name: string, handler: (item?: unknown) => void) => {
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
  useStore: {
    getState: () => ({ hideNoteTitle: fake.hidden }),
    subscribe(_: unknown, cb: (hidden: boolean) => void) {
      fake.toggle = cb;
    }
  }
}));
vi.mock("../src/utils/logger", () => ({
  logger: { debug() {}, info() {}, warn() {}, error: console.error }
}));
vi.mock("../src/utils/dom", () => ({ setDocumentTitle: vi.fn() }));
import { setDocumentTitle } from "../src/utils/dom";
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
import { EVENTS, NOTE_LOCKED } from "@notesnook/core";
import { showToast } from "../src/utils/toast";
import {
  SaveState,
  aboutToSave,
  useEditorStore
} from "../src/stores/editor-store";

beforeEach(() => {
  useEditorStore.setState({
    sessions: [],
    tabs: [],
    tabHistory: {},
    history: [],
    activeTabId: undefined
  });
  fake.hidden = true;
  fake.saved = [];
  fake.kept = [];
  fake.writing = undefined;
  fake.fail = false;
  fake.refusal = "";
  fake.content = { type: "tiptap", data: "prior", dateModified: 1 };
  fake.lockedNotes.clear();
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
    expect(showToast).not.toHaveBeenCalled();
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
      expect.stringContaining("saved once you unlock"),
      expect.anything(),
      0 // until it is read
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
  expect(showToast).not.toHaveBeenCalled();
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

test("closing a new tab before the title timer fires saves the title once", async () => {
  const { store, id, tabId } = openNewNote();
  const done = vi.fn();
  store.queueTitle(id, "typed title", done);
  store.closeTabs(tabId);
  await store.flushPendingEdits();
  expect(fake.saved).toMatchObject([{ title: "typed title" }]);
  await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
});

test("opening another note while the draft is pending never targets that note", async () => {
  const { store, id } = openNewNote();
  aboutToSave.add(id);
  await store.openSession({ ...fake.note, id: "B" } as any);
  await store.flushPendingEdits();
  expect(fake.saved).toMatchObject([{ id: undefined, text: "typed" }]);
  expect(store.getActiveSession()).toMatchObject({
    note: { id: "B" },
    content: { data: "prior" }
  });
  expect(store.getSession(id)).toMatchObject({ note: { id: "note" } });
});

test("finishing a slow draft save does not reopen it in a different tab", async () => {
  const { store, id } = openNewNote();
  let finish = () => {};
  fake.writing = new Promise<void>((resolve) => (finish = resolve));
  const saving = store.saveSessionContent(id, false, {
    type: "tiptap",
    data: "first"
  });
  aboutToSave.add(id);
  await store.openSession({ ...fake.note, id: "B" } as any);
  finish();
  await saving;
  await store.flushPendingEdits();
  expect(fake.saved).toMatchObject([
    { id: undefined, text: "first" },
    { id: "note", text: "typed" }
  ]);
  expect(store.getActiveSession()).toMatchObject({ note: { id: "B" } });
});

test.each([EVENTS.userLoggedOut, EVENTS.syncItemMerged])(
  "closing for %s discards pending timers without saving",
  async (event) => {
    const { store, id } = openNote(false, SaveState.NotSaved);
    await store.init();
    store.queueTitle(id, "cancelled", vi.fn());
    aboutToSave.add(id);
    (fake.events.get(event) as (item: unknown) => void)({
      id: "note",
      deleted: true
    });
    await store.flushPendingEdits();
    expect(fake.saved).toEqual([]);
    expect(aboutToSave.has(id)).toBe(false);
  }
);

test("hiding the title clears the window immediately", async () => {
  const { store, id } = openNote(false, SaveState.Saved);
  await store.init();
  await store.setTitle(id, "Title");
  fake.hidden = false;
  fake.toggle!(false);
  expect(setDocumentTitle).toHaveBeenLastCalledWith("Title");
  fake.hidden = true;
  fake.toggle!(true);
  expect(setDocumentTitle).toHaveBeenLastCalledWith(undefined);
});

test("logout preparation waits for both title and text of a new note", async () => {
  const { store, id } = openNewNote();
  store.queueTitle(id, "heading", vi.fn());
  aboutToSave.add(id);
  expect(await store.flushPendingEdits()).toBe(true);
  expect(fake.saved).toMatchObject([
    { title: "heading" },
    { id: "note", text: "typed" }
  ]);
  expect(showToast).not.toHaveBeenCalled();
});

test("a failed title-only draft blocks logout until it can be saved", async () => {
  const { store, id } = openNewNote();
  fake.fail = true;
  store.queueTitle(id, "Waiting", vi.fn());
  expect(await store.flushPendingEdits()).toBe(false);
  fake.fail = false;
  expect(await store.flushPendingEdits()).toBe(true);
  expect(fake.saved).toMatchObject([{ title: "Waiting" }]);
});

test("a delete for the previous note in this tab leaves the current note open", async () => {
  const { store, id } = openNewNote();
  await store.init();
  await store.openSession(fake.note as any);
  await store.openSession({
    ...fake.note,
    id: "B",
    contentId: "B-body"
  } as any);
  const active = store.getActiveSession()!;
  expect(active.id).not.toEqual(id);
  aboutToSave.add(active.id);
  (fake.events.get(EVENTS.syncItemMerged) as (item: unknown) => void)({
    id: "note",
    deleted: true
  });
  expect(store.getActiveSession()?.id).toBe(active.id);
  expect(aboutToSave.has(active.id)).toBe(true);
});

/** A tab as it is after a restart: not loaded, and without a save state. */
function openedBeforeRestart(isInHistory = false) {
  const { store, tabId, id } = openNote(false, SaveState.Saved);
  useEditorStore.setState((state) => {
    const session = state.sessions.find((s) => s.id === id)! as any;
    session.needsHydration = true;
    delete session.saveState;
    if (isInHistory)
      state.tabs.find((tab) => tab.id === tabId)!.sessionId = "other";
  });
  return { store, id };
}
test.each([false, true])(
  "a tab not looked at since a restart has nothing unsaved (in its history: %s)",
  async (isInHistory) => {
    const { store, id } = openedBeforeRestart(isInHistory);
    expect(store.isEditing(id)).toBe(false);
    expect(await store.flushPendingEdits("note")).toBe(true);
    expect(await store.flushPendingEdits()).toBe(true);
    expect(fake.saved).toEqual([]);
  }
);

test("a note deleted elsewhere offers no copy if it had no unsaved changes", async () => {
  await useEditorStore.getState().init();
  openedBeforeRestart();
  (fake.events.get(EVENTS.syncItemMerged) as (item: unknown) => void)({
    id: "note",
    deleted: true
  });
  expect(showToast).not.toHaveBeenCalled();
});

const textOf = (id: string) =>
  (useEditorStore.getState().getSession(id) as any)?.content?.data;

test("a search result opens the note as it is, not as it was when it was searched", async () => {
  const { store, id } = openNote(false, SaveState.Saved);
  const result = { force: true, rawContent: "highlighted", rawContentDate: 1 };
  await store.openSession(fake.note.id, result);
  expect(textOf(id)).toBe("highlighted");
  fake.content = { type: "tiptap", data: "corrected", dateModified: 2 };
  await store.openSession(fake.note.id, result);
  expect(textOf(id)).toBe("corrected");
});

test("what was typed a moment before the note is opened again is in it", async () => {
  const { store, id } = openNote(false, SaveState.Saved);
  aboutToSave.add(id);
  await store.openSession(fake.note.id, { force: true });
  expect(fake.saved).toMatchObject([{ text: "typed" }]);
  expect(textOf(id)).toBe("typed");
});

test("text that can't be saved stays in the editor when the note is opened again", async () => {
  const { store, id } = openNote(false, SaveState.Saved);
  useEditorStore.setState((state) => {
    (state.sessions.find((s) => s.id === id) as any).content = { data: "mine" };
  });
  aboutToSave.add(id);
  fake.fail = true;
  await store.openSession(fake.note.id, { force: true });
  expect(textOf(id)).toBe("mine");
});

test("what is typed while a note arrives locked waits for the vault", async () => {
  const { store, id } = openNote(false, SaveState.Saved);
  fake.refusal = NOTE_LOCKED;
  aboutToSave.add(id);
  store.saveSessionContentIfNotSaved(id);
  await vi.waitFor(() => expect(fake.kept).toEqual(["typed"]));
});

test("a note locked elsewhere in another tab leaves the one being typed in alone", async () => {
  const { store, id: background } = openNote(false, SaveState.Saved);
  await store.init();
  const { id: active, tabId } = openNote(false, SaveState.Saved);
  useEditorStore.setState((state) => {
    (state.sessions.find((s) => s.id === active) as any).note.id = "other";
  });
  fake.lockedNotes.add(fake.note.id);
  fake.events.get(EVENTS.syncItemMerged)!({
    id: fake.note.contentId,
    type: "tiptap",
    noteId: fake.note.id,
    locked: true
  });
  await vi.waitFor(() =>
    expect(store.getSession(background)?.type).toBe("locked")
  );
  expect(textOf(background)).toBeUndefined();
  expect(useEditorStore.getState().activeTabId).toBe(tabId);
  expect(store.getActiveSession()?.id).toBe(active);
  expect(store.getSession(active)?.type).toBe("default");
});

test("a draft saved while another note opens in its tab isn't replaced by it", async () => {
  const { store, tabId, id } = openNote(false, SaveState.Saved);
  aboutToSave.add(id);
  store.addSession({
    type: "default",
    id,
    tabId,
    note: { ...fake.note, id: "other" },
    saveState: SaveState.Saved,
    sessionId: "1"
  } as any);
  await vi.waitFor(() =>
    expect(fake.saved).toMatchObject([{ id: fake.note.id, text: "typed" }])
  );
  expect((store.getSession(id) as any).note.id).toBe(fake.note.id);
  expect((store.getActiveSession() as any).note.id).toBe("other");
});
