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

import SparkMD5 from "spark-md5";
import type Database from "../api/index.js";
import { sanitizeTag } from "../collections/tags.js";
import { ContentItem, Note, Notebook } from "../types.js";
import { AccessProfile, NoteAccess, RuleKey } from "./access.js";
import { markdownToHtml, Pictures } from "./markdown.js";
import {
  MAX_TITLE,
  NoteTools,
  NoteToolsHooks,
  optional,
  Refusal,
  same,
  text,
  ToolDefinition,
  ToolResult
} from "./note-tools.js";

const MOST_QUERIES = 8;
const MOST_FOUND = 50;
/** Of all the notes in one answer together. */
const MOST_CHARACTERS = 2_000_000;
const MOST_PICTURES = 200;
const LARGEST_PICTURE = 10 * 1024 * 1024;
const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MOST_TAGS = 20;
/** The app that asked is told after 80 s that nothing was saved: it has to stay true. */
const LONGEST_SAVE = 75_000;

export type GivenPicture = { name: string; mime: string; data: string };

export type AppToolsHooks = NoteToolsHooks & {
  /** Whether the user's plan has "Sync off" for a note. */
  canTurnSyncOff(): Promise<boolean>;
  /** A picture as Notesnook would keep it: smaller, if the user's plan or settings say so. */
  prepare(picture: GivenPicture): Promise<GivenPicture>;
  /** Shows a note in the app's window. */
  open(noteId: string): Promise<void>;
};

const string = { type: "string" };
const strings = { type: "array", items: string };
const DEFINITIONS: ToolDefinition[] = [
  {
    name: "connection",
    description: "What this app may do here.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: "find_notes",
    description:
      "The notes that fit any of several searches best, as Markdown. Without a search, the ones edited last.",
    inputSchema: {
      type: "object",
      properties: {
        queries: { ...strings, maxItems: MOST_QUERIES },
        limit: { type: "integer", minimum: 1, maximum: MOST_FOUND },
        characters: {
          type: "integer",
          minimum: 100,
          description: "No more than this of each note"
        },
        exceptTags: { ...strings, description: "Leave out notes tagged so" }
      }
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: "save_note",
    description:
      "Save a note, with its pictures: all of it, or nothing. Replaces an earlier one if the user hasn't changed that since.",
    inputSchema: {
      type: "object",
      properties: {
        title: string,
        markdown: {
          ...string,
          description: "The text. ![…](name) is where the picture so named goes"
        },
        pictures: {
          type: "array",
          maxItems: MOST_PICTURES,
          items: {
            type: "object",
            properties: {
              name: string,
              mime: { enum: PICTURE_TYPES },
              data: { ...string, description: "Base64" }
            },
            required: ["name", "mime", "data"]
          }
        },
        notebook: { ...string, description: "Its id or name" },
        tags: { ...strings, maxItems: MOST_TAGS },
        sync: {
          type: "boolean",
          description: "false: the note stays on this computer"
        },
        replaces: {
          type: "object",
          properties: { id: string, version: string },
          required: ["id", "version"]
        }
      },
      required: ["title", "markdown"]
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false
    }
  },
  {
    name: "open_note",
    description: "Show a note in Notesnook's window.",
    inputSchema: {
      type: "object",
      properties: { id: string },
      required: ["id"]
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  }
];

/**
 * What an app such as DA Assistant does with the notes: it saves what the user
 * tells it to, and looks notes up for a model of its own. It is held to its
 * access profile as an AI tool is, but gets its answers as data, and has nothing
 * a model is to choose from.
 */
export class AppTools extends NoteTools {
  constructor(
    db: Database,
    profile: AccessProfile,
    private readonly appName: string,
    protected readonly hooks: AppToolsHooks
  ) {
    super(db, profile, appName, hooks);
  }

  definitions(): ToolDefinition[] {
    return DEFINITIONS;
  }

  protected answer(
    name: string,
    args: Record<string, unknown>
  ): Promise<ToolResult> {
    switch (name) {
      case "connection":
        return this.connection();
      case "find_notes":
        return this.find(args);
      case "save_note":
        return this.save(args);
      default:
        return this.open(text(args.id, "id"));
    }
  }

  private async connection(): Promise<ToolResult> {
    const levels = await this.access.levels(await this.newestFirst());
    const all = await this.db.notebooks.all.items();
    const allowed = await this.access.notebookLevels(all.map((n) => n.id));
    const notebooks = [];
    for (const { id } of all)
      if ((allowed.get(id) ?? this.profile.everything) === "write")
        notebooks.push({
          id,
          title: (await this.db.notebooks.breadcrumbs(id))
            .map((n) => n.title)
            .join(" / ")
        });
    const usual = await this.usualNotebook();
    const data = {
      isSignedIn: await this.isSignedIn(),
      canTurnSyncOff: await this.hooks.canTurnSyncOff(),
      asksFirst: this.profile.askFirst,
      canSaveAnywhere: this.profile.everything === "write",
      notebooks: notebooks.sort((a, b) => a.title.localeCompare(b.title)),
      /** Where a note goes that is saved without saying where. */
      notebook: usual?.id,
      /** Its name in "AI access", for telling the user where to give more. */
      profile: this.profile.name,
      notes: [...levels.values()].filter((level) => level !== "none").length
    };
    return { text: `${data.notes} notes can be read.`, data };
  }

  private async find(args: Record<string, unknown>): Promise<ToolResult> {
    const queries = list(args.queries).slice(0, MOST_QUERIES);
    const limit = within(args.limit, 1, MOST_FOUND, 20);
    const characters = within(args.characters, 100, MOST_CHARACTERS, 50_000);
    const leftOut = await this.withTags(list(args.exceptTags));

    // a note high up for several searches comes before one that is for one
    const found = new Map<string, { score: number; queries: number[] }>();
    const add = async (ids: string[], query?: number) => {
      const levels = await this.access.levels(ids);
      ids
        .filter((id) => (levels.get(id) ?? "none") !== "none")
        .filter((id) => !leftOut.has(id))
        .forEach((id, place) => {
          const note = found.get(id) || { score: 0, queries: [] };
          note.score += 1 / (60 + place);
          if (query !== undefined) note.queries.push(query);
          found.set(id, note);
        });
    };
    for (const [i, query] of queries.entries())
      await add(await this.db.lookup.notes(query).ids(), i);
    if (!queries.length) await add(await this.newestFirst());

    const best = [...found]
      .sort(([, a], [, b]) => b.score - a.score)
      .slice(0, limit);
    const notes = [];
    let left = MOST_CHARACTERS;
    for (const [id, { queries }] of best) {
      const note = await this.db.notes.note(id);
      if (!note) continue;
      const whole = await this.markdown(note);
      const markdown = whole.slice(0, Math.min(characters, left));
      left -= markdown.length;
      notes.push({
        id,
        title: note.title,
        notebooks: await this.titles(note, "notebook"),
        tags: await this.titles(note, "tag"),
        dateEdited: note.dateEdited,
        queries,
        markdown,
        ...(markdown.length < whole.length ? { isCut: true } : {})
      });
    }
    this.hooks.used(
      queries.length
        ? `searched for ${queries.map((q) => `"${q.slice(0, 80)}"`).join(", ")}`
        : "read the latest notes",
      notes
    );
    return {
      text: `${notes.length} of ${found.size} notes.`,
      data: { notes, total: found.size }
    };
  }

  private async save(args: Record<string, unknown>): Promise<ToolResult> {
    const started = Date.now();
    const title = text(args.title, "title").slice(0, MAX_TITLE);
    const body = text(args.markdown, "markdown");
    const isLocal = args.sync === false;
    if (isLocal && !(await this.hooks.canTurnSyncOff()))
      throw new Refusal(
        "Keeping a note on this computer only (Sync off) isn't in your Notesnook plan."
      );
    const old = await this.replaceable(this.db, args.replaces, isLocal);
    const notebook = old ? undefined : await this.place(args.notebook);
    const pictures = await this.pictures(args.pictures);

    await this.allowed({
      kind: old ? "update" : "create",
      noteId: old?.note.id,
      title: old?.title || title,
      notebook: notebook?.title,
      before: old ? await this.markdown(old.note) : "",
      after: body
    });
    const save = async (tx: Database, html: string) => {
      let id: string;
      let profile: AccessProfile;
      if (old) {
        profile = this.currentProfile();
        const now = await this.replaceable(tx, args.replaces, isLocal, profile);
        if (!now)
          throw new Refusal("The note has changed meanwhile. Save it again.");
        id = now.note.id;
        await this.keepAsVersion(tx, now.note, now.content);
        await tx.notes.add({
          id,
          // a name the user gave it since stays
          ...(now.title ? {} : { title }),
          sessionId: this.sessionId(),
          content: { type: "tiptap", data: html }
        });
      } else {
        profile = await this.mayStillAddTo(tx, notebook);
        id = (await tx.notes.add({
          title,
          ...(isLocal ? { localOnly: true } : {}),
          sessionId: this.sessionId(),
          content: { type: "tiptap", data: html }
        })) as string;
        if (notebook) await tx.notes.addToNotebook(notebook.id, id);
      }
      for (const name of list(args.tags).slice(0, MOST_TAGS)) {
        const tag =
          (await tx.tags.find(sanitizeTag(name)))?.id ||
          (await tx.tags.add({ title: name }));
        await tx.relations.add({ type: "tag", id: tag }, { type: "note", id });
      }
      this.checkProfile(profile, old && id);
      if (Date.now() - started > LONGEST_SAVE)
        throw new Error("Saving took too long, so nothing was saved.");
      return id;
    };
    const id = await this.withPictures(
      markdownToHtml(body, pictures) || "<p></p>",
      (html) => this.db.transaction((tx) => save(tx, html))
    );
    if (old) await this.showInEditor(id);

    const note = (await this.db.notes.note(id)) as Note;
    this.hooks.used(old ? "changed" : "created", [note]);
    return {
      text: `Saved "${note.title}".`,
      data: {
        id,
        version: versionOf(note, await this.db.content.findByNoteId(id)),
        hasReplaced: !!old,
        title: note.title,
        notebooks: await this.titles(note, "notebook")
      }
    };
  }

  private async open(id: string): Promise<ToolResult> {
    const note = await this.note(id, "read");
    await this.hooks.open(id);
    return { text: `Opened "${note.title}".`, data: { id } };
  }

  /**
   * The note an app saved earlier, if it still is as the app left it, but for a
   * name the user gave it since. Any other stays as it is.
   */
  private async replaceable(
    db: Database,
    replaces: unknown,
    isLocal: boolean,
    profile = this.profile
  ): Promise<
    { note: Note; content?: ContentItem; title?: string } | undefined
  > {
    const { id, version } = (replaces || {}) as Record<string, unknown>;
    if (typeof id !== "string" || typeof version !== "string") return;
    const level = await new NoteAccess(db, profile).level(id);
    if (level !== "write" || this.hooks.isBusy(id)) return;
    const note = await db.notes.note(id);
    const content = await db.content.findByNoteId(id);
    if (!note || !!note.localOnly !== isLocal) return;
    const [text, title] = versionOf(note, content).split(".");
    const [textThen, titleThen] = version.split(".");
    if (text !== textThen) return;
    return {
      note,
      content,
      title: title === titleThen ? undefined : note.title
    };
  }

  private async place(given: unknown): Promise<Notebook | undefined> {
    const name = optional(given);
    const notebook = name
      ? await this.placeFor(name)
      : await this.usualNotebook();
    if (name && !notebook)
      throw new Refusal(
        "The notebook to save to isn't there, or its AI access doesn't allow saving to it."
      );
    if (!notebook && this.profile.everything !== "write")
      throw new Refusal(
        (await this.ownPlaces()).length
          ? `"${this.appName}" may save to several notebooks here: choose one of them in its settings.`
          : `"${this.appName}" may not save to any notebook yet. In Notesnook, right-click the one it is to save to and choose AI access, "${this.profile.name}", Can read and change.`
      );
    return notebook;
  }

  /**
   * Where a note goes that is saved without saying where: the notebook the app may
   * save to, or of several, the one with the app's name, made when it was added.
   */
  private async usualNotebook() {
    if (this.profile.everything === "write") return;
    const places = await this.ownPlaces();
    const named = places.filter(({ title }) => same(title, this.appName));
    if (places.length === 1) return places[0];
    if (named.length === 1) return named[0];
  }

  /** The notebooks with a rule of their own that lets notes be saved to them. */
  private async ownPlaces() {
    const ids = (Object.keys(this.profile.rules) as RuleKey[])
      .filter((key) => key.startsWith("notebook:"))
      .filter((key) => this.profile.rules[key] === "write")
      .map((key) => key.slice("notebook:".length));
    const there: Notebook[] = [];
    for (const id of ids) {
      const notebook = await this.db.notebooks.notebook(id);
      if (notebook) there.push(notebook);
    }
    return there;
  }

  private async pictures(given: unknown): Promise<Pictures> {
    const pictures = new Map<string, string>();
    if (!Array.isArray(given) || !given.length) return pictures;
    if (!(await this.isSignedIn()))
      throw new Refusal(
        "Notesnook keeps pictures only while you're signed in to it."
      );
    if (given.length > MOST_PICTURES)
      throw new Refusal(`More than ${MOST_PICTURES} pictures.`);
    for (const picture of given as GivenPicture[]) {
      const { name, mime, data } = picture || {};
      if (
        typeof name !== "string" ||
        !/^[^()<>\s]{1,200}$/.test(name) ||
        !PICTURE_TYPES.includes(mime) ||
        typeof data !== "string" ||
        !data ||
        /[^A-Za-z0-9+/=]/.test(data)
      )
        throw new Refusal("That isn't a picture Notesnook can take.");
      if (data.length * 0.75 > LARGEST_PICTURE)
        throw new Refusal(`The picture ${name} is larger than 10 MB.`);
      const kept = await this.hooks.prepare({ name, mime, data });
      pictures.set(name, `data:${kept.mime};base64,${kept.data}`);
    }
    return pictures;
  }

  /**
   * Keeps the pictures in `html` as attachments, then saves the text with links
   * to them. Encrypting them takes a while and may need the user's key from the
   * server: neither can be done while the notes are locked by a transaction.
   */
  private async withPictures<T>(
    html: string,
    save: (html: string) => Promise<T>
  ): Promise<T> {
    const before = Date.now();
    const { content, links } = await this.db.content.prepare({
      type: "tiptap",
      noteId: "new",
      data: html
    });
    try {
      const kept = content.data as string;
      if (/<img [^>]*src="data:/.test(kept))
        throw new Error(
          "Notesnook couldn't keep a picture, so nothing was saved."
        );
      return await save(kept);
    } catch (e) {
      // pictures nothing else has
      for (const hash of new Set(links?.hashes)) {
        const picture = await this.db.attachments.attachment(hash);
        if (!picture || (picture.dateCreated || 0) < before) continue;
        if (await this.db.relations.to(picture, "note").count()) continue;
        await this.db.attachments.remove(hash, false);
      }
      throw e;
    }
  }

  private isSignedIn = async () => !!(await this.db.user.getUser());

  private async withTags(names: string[]) {
    if (!names.length) return new Set<string>();
    const tags = (await this.db.tags.all.items()).filter((tag) =>
      names.some((name) => same(tag.title, name.replace(/^#/, "")))
    );
    const related = await this.db.relations
      .from({ type: "tag", ids: tags.map((tag) => tag.id) }, "note")
      .get();
    return new Set(related.map((relation) => relation.toId));
  }

  private async titles(note: Note, type: "notebook" | "tag") {
    const items = await this.db.relations.to(note, type).resolve();
    return items.map((item) => item.title);
  }
}

/** Another one after any change to the text, and for another title. */
const versionOf = (note: Note, content?: ContentItem) =>
  `${content?.dateModified || 0}.${SparkMD5.hash(note.title)}`;

const list = (value: unknown) =>
  (Array.isArray(value) ? value : []).flatMap((item) => optional(item) || []);
const within = (value: unknown, least: number, most: number, usual: number) =>
  Math.min(most, Math.max(least, Math.floor(Number(value)) || usual));
