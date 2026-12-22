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

/** What an AI tool may do with a note. Ordered: each allows what those before do. */
export const ACCESS_LEVELS = ["none", "read", "write"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export const RULE_TYPES = ["notebook", "tag", "color", "note"] as const;
export type RuleType = (typeof RULE_TYPES)[number];
export type RuleKey = `${RuleType}:${string}`;

/**
 * A named set of rules, used by any number of AI tools. A tool sees only what
 * its profile gives; with nothing set, that is nothing.
 */
export type AccessProfile = {
  id: string;
  name: string;
  /** For notes no rule matches. */
  everything: AccessLevel;
  askFirst: boolean;
  rules: Record<RuleKey, AccessLevel>;
};

export const isWider = (level: AccessLevel, than: AccessLevel) =>
  ACCESS_LEVELS.indexOf(level) > ACCESS_LEVELS.indexOf(than);
const stricter = (a: AccessLevel, b: AccessLevel) => (isWider(a, b) ? b : a);

/**
 * What a profile gives for notes, worked out from where each note is now:
 *
 * 1. a note in the vault, or locked: nothing, whatever the rules say;
 * 2. a rule on the note itself;
 * 3. of its notebooks, tags and colour, the strictest rule. A notebook without
 *    a rule has the one of the nearest notebook it is in;
 * 4. the profile's level for everything.
 *
 * A note marked read only is never given for writing. Notes in the trash, and
 * ones that don't exist, aren't in the result.
 */
export class NoteAccess {
  constructor(
    private readonly db: Database,
    private readonly profile: AccessProfile
  ) {}

  async levels(noteIds: string[]): Promise<Map<string, AccessLevel>> {
    const result = new Map<string, AccessLevel>();
    const ids = [...new Set(noteIds)];
    for (let i = 0; i < ids.length; i += 100)
      await this.addLevels(ids.slice(i, i + 100), result);
    return result;
  }

  async level(noteId: string): Promise<AccessLevel | undefined> {
    return (await this.levels([noteId])).get(noteId);
  }

  private async addLevels(ids: string[], result: Map<string, AccessLevel>) {
    const notes = await this.db
      .sql()
      .selectFrom("notes")
      .where("id", "in", ids)
      .where("type", "==", "note")
      .where((eb) =>
        eb.or([eb("deleted", "is", null), eb("deleted", "==", false)])
      )
      .select(["id", "readonly"])
      .execute();
    if (!notes.length) return;

    const present = notes.map((note) => note.id);
    const locked = await this.locked(present);
    const groups = await this.groupLevels(present);
    for (const { id, readonly } of notes) {
      let level: AccessLevel =
        this.profile.rules[`note:${id}`] ??
        groups.get(id) ??
        this.profile.everything;
      if (readonly) level = stricter(level, "read");
      result.set(id, locked.has(id) ? "none" : level);
    }
  }

  private async locked(ids: string[]) {
    const [contents, vault] = await Promise.all([
      this.db
        .sql()
        .selectFrom("content")
        .where("noteId", "in", ids)
        .where("locked", "==", true)
        .select("noteId")
        .execute(),
      this.db.relations.to({ type: "note", ids }, "vault").get()
    ]);
    return new Set([
      ...contents.map((row) => row.noteId as string),
      ...vault.map((relation) => relation.toId)
    ]);
  }

  /** The strictest rule of each note's notebooks, tags and colours. */
  private async groupLevels(ids: string[]) {
    const levels = new Map<string, AccessLevel>();
    const add = (noteId: string, level?: AccessLevel) => {
      if (!level) return;
      const known = levels.get(noteId);
      levels.set(noteId, known ? stricter(known, level) : level);
    };
    const { rules } = this.profile;
    for (const type of ["tag", "color"] as const)
      for (const { fromId, toId } of await this.db.relations
        .to({ type: "note", ids }, type)
        .get())
        add(toId, rules[`${type}:${fromId}`]);

    const inNotebooks = await this.db.relations
      .to({ type: "note", ids }, "notebook")
      .get();
    const notebooks = await this.notebookLevels(
      inNotebooks.map((relation) => relation.fromId)
    );
    for (const { fromId, toId } of inNotebooks)
      add(toId, notebooks.get(fromId));
    return levels;
  }

  /** Each notebook's own rule, or that of the nearest one it is in. */
  async notebookLevels(ids: string[]) {
    const levels = new Map<string, AccessLevel | undefined>();
    for (const id of new Set(ids)) {
      const seen = new Set<string>();
      let at: string | undefined = id;
      while (at && !seen.has(at) && !this.profile.rules[`notebook:${at}`]) {
        seen.add(at);
        at = await this.db.notebooks.parentId(at);
      }
      levels.set(id, at ? this.profile.rules[`notebook:${at}`] : undefined);
    }
    return levels;
  }

  /** Whether there is anything at all a tool with this profile could change. */
  get canWrite() {
    return (
      this.profile.everything === "write" ||
      Object.values(this.profile.rules).includes("write")
    );
  }
}
