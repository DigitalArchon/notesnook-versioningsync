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

import type Database from "../api/index.js";
import { EVENTS } from "../common.js";
import { getId } from "../utils/id.js";
import { ContentItem, Note, Notebook } from "../types.js";
import { AccessLevel, AccessProfile, NoteAccess } from "./access.js";
import { markdownToHtml } from "./markdown.js";
import { noteToMarkdown, rewriteNote } from "./note-rewrite.js";
import { isInHistory } from "./received-history.js";

const MAX_NOTES = 20;
const MAX_CHARACTERS = 50_000;
const SNIPPET = 160;

/** What is told of a change before it is made. */
export type ProposedChange = {
  kind: "create" | "update" | "append";
  noteId?: string;
  title: string;
  /** The note's present title, if the change gives it another. */
  previousTitle?: string;
  notebook?: string;
  before: string;
  after: string;
};

export const MAX_TITLE = 500;

export type NoteToolsHooks = {
  /** The current tool binding. Missing if the tool was disabled or removed. */
  currentProfile?(): AccessProfile | undefined;
  /** Asked for each change when the profile says so: false, or no answer, is no. */
  approve(change: ProposedChange): Promise<boolean>;
  /** Whether the user is typing in the note just now. */
  isBusy(noteId: string): boolean;
  /** Told of every use, for the log: titles, never contents. */
  used(action: string, notes: { id: string; title: string }[]): void;
};

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, object>;
    required?: string[];
  };
  annotations: Record<string, boolean>;
};
export type ToolResult = {
  text: string;
  isError?: boolean;
  /** The same for a program: what an app gets, and no AI tool. */
  data?: object;
};

/** An answer for the tool, not a fault of the app. */
export class Refusal extends Error {}

const id = {
  type: "string",
  description: "The note's id, from search_notes or list_notes"
};
const limit = {
  type: "integer",
  minimum: 1,
  maximum: MAX_NOTES,
  description: `At most this many (default 10, no more than ${MAX_NOTES} at a time)`
};
const offset = {
  type: "integer",
  minimum: 0,
  description: "How many to skip, to go on where the last answer said"
};
const reads = { readOnlyHint: true, openWorldHint: false };
const writes = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false
};

const READ_TOOLS: ToolDefinition[] = [
  {
    name: "search_notes",
    description:
      "Find the user's notes that contain given words. Matches words, not meanings: use the few words the note would contain. Returns ids, titles and the matching text.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to look for" },
        limit,
        offset
      },
      required: ["query"]
    },
    annotations: reads
  },
  {
    name: "list_notes",
    description:
      "List the user's notes, last edited first. Give a notebook or a tag for only the notes in it. The answer says how many there are if it doesn't have them all.",
    inputSchema: {
      type: "object",
      properties: {
        notebook: { type: "string", description: "A notebook's name or id" },
        tag: { type: "string", description: "A tag's name or id" },
        limit,
        offset
      }
    },
    annotations: reads
  },
  {
    name: "read_note",
    description: "Read one note as Markdown.",
    inputSchema: {
      type: "object",
      properties: {
        id,
        offset: {
          type: "integer",
          minimum: 0,
          description:
            "For a long note: where to go on, as the last answer said"
        }
      },
      required: ["id"]
    },
    annotations: reads
  },
  {
    name: "list_notebooks",
    description: "List the user's notebooks that have notes you can read.",
    inputSchema: { type: "object", properties: {} },
    annotations: reads
  },
  {
    name: "list_tags",
    description: "List the user's tags that are on notes you can read.",
    inputSchema: { type: "object", properties: {} },
    annotations: reads
  }
];

const markdown = { type: "string", description: "The text, as Markdown" };
const WRITE_TOOLS: ToolDefinition[] = [
  {
    name: "create_note",
    description:
      "Make a new note, if the user has allowed you to. They may be asked again first.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        markdown,
        notebook: {
          type: "string",
          description: "The name or id of the notebook to put it in"
        }
      },
      required: ["title", "markdown"]
    },
    annotations: writes
  },
  {
    name: "append_to_note",
    description:
      "Add text to the end of a note, if the user has allowed you to change it. They may be asked again first.",
    inputSchema: {
      type: "object",
      properties: { id, markdown },
      required: ["id", "markdown"]
    },
    annotations: writes
  },
  {
    name: "update_note",
    description:
      "Replace the whole text of a note, and its title if given. Read the note first, and keep what should stay. Works on notes the user has allowed you to change, and they may be asked again first.",
    inputSchema: {
      type: "object",
      properties: {
        id,
        markdown,
        title: {
          type: "string",
          description: "A new title, if it should change"
        }
      },
      required: ["id", "markdown"]
    },
    annotations: { ...writes, destructiveHint: true }
  }
];

/**
 * What an AI tool can do with the notes, within its profile. Each call goes
 * through NoteAccess before any answer is made: a note the tool can't read
 * doesn't exist for it, in searches, lists, counts or by its id.
 */
export class NoteTools {
  protected readonly access: NoteAccess;
  /** For version labels: the tool's name as letters, digits and dashes. */
  private readonly slug: string;

  constructor(
    protected readonly db: Database,
    protected readonly profile: AccessProfile,
    toolName: string,
    protected readonly hooks: NoteToolsHooks
  ) {
    this.access = new NoteAccess(db, profile);
    this.slug =
      toolName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 32) || "tool";
  }

  /**
   * All of them, whatever the profile allows now: many AI tools ask for this
   * list once, and wouldn't learn that the user has allowed changes since.
   */
  definitions(): ToolDefinition[] {
    return [...READ_TOOLS, ...WRITE_TOOLS];
  }

  async call(
    name: string,
    args: Record<string, unknown> = {}
  ): Promise<ToolResult> {
    if (!this.definitions().some((tool) => tool.name === name))
      return { text: `There is no tool ${name}.`, isError: true };
    try {
      return await this.answer(name, args);
    } catch (e) {
      if (e instanceof Refusal) return { text: e.message, isError: true };
      throw e;
    }
  }

  protected async answer(
    name: string,
    args: Record<string, unknown>
  ): Promise<ToolResult> {
    if (!this.access.canWrite && WRITE_TOOLS.some((tool) => tool.name === name))
      throw new Refusal(
        "The user hasn't allowed you to add or change notes. They can, in Notesnook: AI access, in the menu of a note or notebook."
      );
    switch (name) {
      case "search_notes":
        return await this.search(
          text(args.query, "query"),
          count(args.limit),
          start(args.offset)
        );
      case "list_notes":
        return await this.list(
          optional(args.notebook),
          optional(args.tag),
          count(args.limit),
          start(args.offset)
        );
      case "read_note":
        return await this.read(text(args.id, "id"), start(args.offset));
      case "list_notebooks":
        return await this.listNotebooks();
      case "list_tags":
        return await this.listTags();
      case "create_note":
        return await this.create(
          text(args.title, "title").slice(0, MAX_TITLE),
          text(args.markdown, "markdown"),
          optional(args.notebook)
        );
      case "append_to_note":
        return await this.change(
          text(args.id, "id"),
          text(args.markdown, "markdown"),
          "append"
        );
      default:
        return await this.change(
          text(args.id, "id"),
          text(args.markdown, "markdown"),
          "update",
          optional(args.title)
        );
    }
  }

  private async search(
    query: string,
    limit: number,
    offset: number
  ): Promise<ToolResult> {
    const ids = await this.db.lookup.notes(query).ids();
    const { notes, total } = await this.readable(ids, limit, offset);
    this.hooks.used(`searched for "${query.slice(0, 80)}"`, notes);
    if (!notes.length) return { text: noneAt(total) };
    const found = await Promise.all(
      notes.map(
        async (note) =>
          `${await this.describe(note)}\n${await this.snippet(note, query)}`
      )
    );
    return {
      text: `${found.join("\n\n")}${whichOf(offset, notes.length, total)}`
    };
  }

  private async list(
    notebook: string | undefined,
    tag: string | undefined,
    limit: number,
    offset: number
  ): Promise<ToolResult> {
    let ids: string[];
    if (notebook) {
      const at = await this.findNotebook(notebook);
      ids = at ? await this.db.notebooks.notes(at.id) : [];
    } else if (tag) {
      const at = (await this.db.tags.all.items()).find(
        (t) => t.id === tag || same(t.title, tag.replace(/^#/, ""))
      );
      ids = at
        ? (
            await this.db.relations
              .from({ type: "tag", id: at.id }, "note")
              .get()
          ).map((r) => r.toId)
        : [];
    } else ids = [];
    const sorted = await this.newestFirst(notebook || tag ? ids : undefined);
    const { notes, total } = await this.readable(sorted, limit, offset);
    this.hooks.used(
      notebook
        ? `listed notebook "${notebook}"`
        : tag
        ? `listed tag "${tag}"`
        : "listed notes",
      notes
    );
    // a notebook it can't see anything in is the same as none of that name
    if (!notes.length) return { text: noneAt(total) };
    const lines = await Promise.all(notes.map((note) => this.describe(note)));
    return {
      text: `${lines.join("\n")}${whichOf(offset, notes.length, total)}`
    };
  }

  private async read(noteId: string, offset: number): Promise<ToolResult> {
    const note = await this.note(noteId, "read");
    const body = await this.markdown(note);
    this.hooks.used("read", [note]);
    const part = body.slice(offset, offset + MAX_CHARACTERS);
    const rest =
      offset + part.length < body.length
        ? `\n\n(There is more: go on with offset ${offset + part.length}.)`
        : "";
    return { text: `${await this.describe(note)}\n\n${part}${rest}` };
  }

  private async listNotebooks(): Promise<ToolResult> {
    const lines: string[] = [];
    for (const notebook of await this.db.notebooks.all.items()) {
      const levels = await this.access.levels(
        await this.db.notebooks.notes(notebook.id)
      );
      const readable = [...levels.values()].filter(
        (level) => level !== "none"
      ).length;
      if (readable)
        lines.push(
          `${notebook.title} (${readable} notes) [id: ${notebook.id}]`
        );
    }
    this.hooks.used("listed notebooks", []);
    return { text: lines.join("\n") || "No notebooks." };
  }

  private async listTags(): Promise<ToolResult> {
    const lines: string[] = [];
    for (const tag of await this.db.tags.all.items()) {
      const notes = await this.db.relations
        .from({ type: "tag", id: tag.id }, "note")
        .get();
      const levels = await this.access.levels(notes.map((r) => r.toId));
      const readable = [...levels.values()].filter(
        (level) => level !== "none"
      ).length;
      if (readable)
        lines.push(`#${tag.title} (${readable} notes) [id: ${tag.id}]`);
    }
    this.hooks.used("listed tags", []);
    return { text: lines.join("\n") || "No tags." };
  }

  private async create(
    title: string,
    body: string,
    notebookName?: string
  ): Promise<ToolResult> {
    const notebook = await this.placeFor(notebookName);
    if (notebookName && !notebook)
      throw new Refusal(
        `There is no notebook "${notebookName}" you can add notes to.`
      );
    if (!notebook && this.profile.everything !== "write")
      throw new Refusal(
        "You can only add notes to certain notebooks: give one. list_notebooks lists those you can read."
      );
    await this.allowed({
      kind: "create",
      title,
      notebook: notebook?.title,
      before: "",
      after: body
    });
    const html = markdownToHtml(body) || "<p></p>";
    const noteId = await this.db.transaction(async (tx) => {
      const current = await this.mayStillAddTo(tx, notebook);
      const id = await tx.notes.add({
        title,
        sessionId: this.sessionId(),
        content: { type: "tiptap", data: html }
      });
      if (notebook) await tx.notes.addToNotebook(notebook.id, id);
      this.checkProfile(current);
      return id;
    });
    this.hooks.used("created", [{ id: noteId, title }]);
    return { text: `Made the note "${title}". [id: ${noteId}]` };
  }

  /** The notebook of that name or id, if notes may be added to it. */
  protected async placeFor(nameOrId?: string) {
    const notebook = nameOrId && (await this.findNotebook(nameOrId));
    if (!notebook) return;
    const levels = await this.access.notebookLevels([notebook.id]);
    if ((levels.get(notebook.id) ?? this.profile.everything) === "write")
      return notebook;
  }

  /** Looks again at what was found before the user was asked. */
  protected async mayStillAddTo(tx: Database, notebook?: Notebook) {
    const current = this.currentProfile();
    let permission = current.everything;
    if (notebook) {
      const target = await tx.notebooks.collection.get(notebook.id);
      if (
        !target ||
        target.type !== "notebook" ||
        target.title !== notebook.title
      )
        throw new Refusal("The notebook changed. Ask again.");
      const access = new NoteAccess(tx, current);
      permission =
        (await access.notebookLevels([notebook.id])).get(notebook.id) ??
        permission;
    }
    if (permission !== "write")
      throw new Refusal("Access to create notes changed.");
    this.checkProfile(current);
    return current;
  }

  private async change(
    noteId: string,
    body: string,
    kind: "append" | "update",
    newTitle?: string
  ): Promise<ToolResult> {
    const note = await this.note(noteId, "write");
    const original = await this.db.content.findByNoteId(noteId);
    const data = original && !original.locked ? original.data : "";
    const before = await noteToMarkdown(data);
    if (
      kind === "update" &&
      (await this.db.relations.from(note, "attachment").count())
    )
      throw new Refusal(
        "This note has pictures or files, which replacing its text would lose. Use append_to_note, or ask the user to edit it."
      );
    const title = newTitle?.slice(0, MAX_TITLE) || note.title;
    const previousTitle = title === note.title ? undefined : note.title;
    const html =
      kind === "append"
        ? data + markdownToHtml(body)
        : (await rewriteNote(data, body)) || "<p></p>";
    if (html === data && previousTitle === undefined)
      return { text: `"${title}" reads like that already.` };
    // what the note will be, not only what the tool wrote
    const after = await noteToMarkdown(html);
    await this.allowed({ kind, noteId, title, previousTitle, before, after });
    await this.db.transaction(async (tx) => {
      const profile = this.currentProfile();
      const access = new NoteAccess(tx, profile);
      if ((await access.level(noteId)) !== "write")
        throw new Refusal("Access to this note changed.");
      const current = await tx.notes.note(noteId);
      const content = await tx.content.findByNoteId(noteId);
      if (
        !current ||
        current.title !== note.title ||
        current.dateModified !== note.dateModified ||
        current.contentId !== note.contentId ||
        content?.id !== original?.id ||
        content?.dateModified !== original?.dateModified ||
        content?.data !== original?.data ||
        (kind === "update" &&
          (await tx.relations.from(current, "attachment").count()))
      )
        throw new Refusal(
          "The note has changed meanwhile. Read it again first."
        );

      await this.keepAsVersion(tx, current, content);
      this.checkProfile(profile, noteId);
      await tx.notes.add({
        id: noteId,
        ...(kind === "update" && newTitle ? { title } : {}),
        sessionId: this.sessionId(),
        content: { type: "tiptap", data: html }
      });
      this.checkProfile(profile, noteId);
    });
    await this.showInEditor(noteId);
    this.hooks.used(kind === "append" ? "added to" : "changed", [
      { id: noteId, title }
    ]);
    return {
      text: `${kind === "append" ? "Added to" : "Changed"} "${title}".`
    };
  }

  /** What the note is before a change, if its history doesn't have that yet. */
  protected async keepAsVersion(
    tx: Database,
    note: Note,
    content?: ContentItem
  ) {
    if (content && (await isInHistory(tx, note.id, content.data, note.title)))
      return;
    await tx.noteHistory.add(getId(), {
      noteId: note.id,
      title: note.title,
      type: content?.type ?? "tiptap",
      data: content?.data ?? "<p></p>"
    });
  }

  /** An open editor takes a change in as it does what sync brings. */
  protected async showInEditor(noteId: string) {
    for (const item of [
      await this.db.notes.note(noteId),
      await this.db.content.findByNoteId(noteId)
    ])
      if (item) this.db.eventManager.publish(EVENTS.syncItemMerged, item, true);
  }

  protected currentProfile() {
    const current = this.hooks.currentProfile
      ? this.hooks.currentProfile()
      : this.profile;
    if (
      !current ||
      current.id !== this.profile.id ||
      (current.askFirst && !this.profile.askFirst)
    )
      throw new Refusal("The access profile changed. Ask again.");
    return current;
  }

  protected checkProfile(profile: AccessProfile, noteId?: string) {
    if (this.currentProfile() !== profile)
      throw new Refusal("The access profile changed. Ask again.");
    if (noteId && this.hooks.isBusy(noteId))
      throw new Refusal(
        "The user is writing in this note just now. Try again in a little while."
      );
  }

  protected async allowed(change: ProposedChange) {
    if (this.profile.askFirst && !(await this.hooks.approve(change)))
      throw new Refusal("The user didn't allow this change.");
  }

  /** A note the tool may use so, or the same answer as for none at all. */
  protected async note(noteId: string, need: AccessLevel): Promise<Note> {
    const level = await this.access.level(noteId);
    const note =
      level && level !== "none" && (await this.db.notes.note(noteId));
    if (!note) throw new Refusal(`There is no note with the id ${noteId}.`);
    if (need === "write" && level !== "write")
      throw new Refusal(
        "You can read this note, but not change it. The user can allow that in Notesnook: AI access, in the note's menu."
      );
    return note;
  }

  /** Some of the notes the tool may read, and how many of those there are. */
  private async readable(ids: string[], limit: number, offset: number) {
    const levels = await this.access.levels(ids);
    const readable = ids.filter((id) => (levels.get(id) ?? "none") !== "none");
    const notes: Note[] = [];
    for (const id of readable.slice(offset, offset + limit)) {
      const note = await this.db.notes.note(id);
      if (note) notes.push(note);
    }
    return { notes, total: readable.length };
  }

  protected async newestFirst(ids?: string[]) {
    if (ids && !ids.length) return [];
    const rows = await this.db
      .sql()
      .selectFrom("notes")
      .where("type", "==", "note")
      .$if(!!ids, (eb) => eb.where("id", "in", ids!.slice(0, 5000)))
      .orderBy("dateEdited", "desc")
      .select("id")
      .execute();
    return rows.map((row) => row.id);
  }

  protected async findNotebook(nameOrId: string) {
    return (await this.db.notebooks.all.items()).find(
      (n) => n.id === nameOrId || same(n.title, nameOrId)
    );
  }

  protected async markdown(note: Note) {
    const content = await this.db.content.findByNoteId(note.id);
    return content && !content.locked ? noteToMarkdown(content.data) : "";
  }

  private async describe(note: Note) {
    const [notebooks, tags] = await Promise.all([
      this.db.relations.to(note, "notebook").resolve(),
      this.db.relations.to(note, "tag").resolve()
    ]);
    return [
      `${note.title} [id: ${note.id}]`,
      notebooks.length && `in ${notebooks.map((n) => n.title).join(", ")}`,
      tags.length && tags.map((t) => `#${t.title}`).join(" "),
      `edited ${new Date(note.dateEdited).toISOString().slice(0, 10)}`
    ]
      .filter(Boolean)
      .join(" · ");
  }

  /** The text around the first of the words found. */
  private async snippet(note: Note, query: string) {
    const plain =
      (await this.db.notes.export(note.id, {
        format: "txt",
        disableTemplate: true
      })) || "";
    const body = plain.replace(/\s+/g, " ").trim();
    const lower = body.toLowerCase();
    const places = query
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 1)
      .map((word) => lower.indexOf(word))
      .filter((at) => at >= 0);
    const at = Math.max(0, (places.length ? Math.min(...places) : 0) - 60);
    const part = body.slice(at, at + SNIPPET);
    return `${at ? "…" : ""}${part}${at + SNIPPET < body.length ? "…" : ""}`;
  }

  protected sessionId = () => `ai-${this.slug}-${Date.now()}.${getId()}`;
}

/** The AI tool a version was made by, if it was one: its name in small letters. */
export function toolOfSession(sessionId: string) {
  return sessionId
    .match(/[_-]ai-([a-z0-9-]+)-\d+(?:\.[a-f0-9]+)?$/)?.[1]
    .replace(/-/g, " ");
}

export const same = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();
const count = (value: unknown) =>
  Math.min(MAX_NOTES, Math.max(1, Math.floor(Number(value)) || 10));
const start = (value: unknown) => Math.max(0, Math.floor(Number(value)) || 0);
const noneAt = (total: number) =>
  total ? `No more: there are ${total} in all.` : "No notes found.";
/** Said when an answer doesn't have all: an AI takes what it gets for all there is. */
function whichOf(offset: number, shown: number, total: number) {
  if (shown >= total) return "";
  const last = offset + shown;
  const next = last < total ? ` For the next ones, use offset ${last}.` : "";
  return `\n\n(These are ${offset + 1} to ${last} of ${total}.${next})`;
}
export const optional = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
export function text(value: unknown, name: string) {
  if (typeof value !== "string" || !value.trim())
    throw new Refusal(`"${name}" is missing.`);
  return name === "markdown" ? value : value.trim();
}
