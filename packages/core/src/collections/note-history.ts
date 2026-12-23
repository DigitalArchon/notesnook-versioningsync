/*
This file is part of the Notesnook project (https://notesnook.com/)

Copyright (C) 2023 Streetwriters (Private) Limited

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

import Database from "../api/index.js";
import { isCipher } from "../utils/crypto.js";
import { FilteredSelector, SQLCollection } from "../database/sql-collection.js";
import {
  ContentItem,
  HistorySession,
  isDeleted,
  NoteContent
} from "../types.js";
import { makeSessionContentId } from "../utils/id.js";
import { logger } from "../logger.js";
import { sql } from "@streetwriters/kysely";
import { ICollection } from "./collection.js";
import { SessionContent } from "./session-content.js";
import { publishHistoryDeleted } from "../da/history-events.js";
import { removeReceived } from "../da/covered-versions.js";
import {
  SET_ASIDE_LIKE,
  isReceivedSession,
  tidySetAside
} from "../da/received-versions.js";
import { recordSave, tidySaves } from "../da/version-saves.js";
import { VAULT_ERRORS } from "../api/vault.js";

const CLEANUP_INTERVAL = 60 * 60 * 1000;

export class NoteHistory implements ICollection {
  name = "notehistory";
  sessionContent;
  readonly collection: SQLCollection<"notehistory", HistorySession>;
  constructor(private readonly db: Database) {
    this.sessionContent = new SessionContent(db);
    this.collection = new SQLCollection(
      db.sql,
      "notehistory",
      db.eventManager,
      db.sanitizer
    );
  }

  async init() {
    await this.collection.init();
    await this.sessionContent.init();

    // run cleanup once for logged out users
    if (!(await this.db.user.getUser())) this.cleanupInBackground();
  }

  // async get(noteId: string, order: "asc" | "desc" = "desc") {
  //   if (!noteId) return [];

  //   // const indices = this.collection.indexer.indices;
  //   // const sessionIds = indices.filter((id) => id.startsWith(noteId));
  //   // if (sessionIds.length === 0) return [];
  //   // const history = await this.getSessions(sessionIds);

  //   // return history.sort(function (a, b) {
  //   //   return b.dateModified - a.dateModified;
  //   // });
  // const history = await this.db
  //   .sql()
  //   .selectFrom("notehistory")
  //   .where("noteId", "==", noteId)
  //     .orderBy(`dateModified ${order}`)
  //     .selectAll()
  //     .execute();
  //   return history as HistorySession[];
  // }
  get(noteId: string) {
    return new FilteredSelector<HistorySession>(
      "notehistory",
      this.db
        .sql()
        .selectFrom("notehistory")
        .where("noteId", "==", noteId)
        .where("id", "not like", SET_ASIDE_LIKE)
    );
  }

  /** DA fork: also those that are set aside (da/received-versions) */
  all(noteId: string) {
    return new FilteredSelector<HistorySession>(
      "notehistory",
      this.db.sql().selectFrom("notehistory").where("noteId", "==", noteId)
    );
  }

  async add(
    sessionId: string,
    content: Partial<NoteContent<boolean>> & {
      noteId: string;
      locked?: boolean;
      title?: string;
      dateEdited?: number;
    }
  ) {
    const { noteId } = content;
    let { locked } = content;
    sessionId = `${noteId}_${sessionId}`;

    if (await this.collection.exists(sessionId)) {
      await this.collection.update([sessionId], {
        locked
      });
    } else {
      // DA fork: a version for a new title only gets the text the note has
      if (locked === undefined && !content.data)
        locked = !!(await this.db.content.findByNoteId(noteId))?.locked;
      await this.collection.upsert({
        type: "session",
        id: sessionId,
        sessionContentId: makeSessionContentId(sessionId),
        noteId,
        dateCreated: Date.now(),
        dateModified: Date.now(),
        localOnly: true,
        locked
      });
    }

    await this.sessionContent.add(sessionId, content, locked);
    await recordSave(
      this.db,
      sessionId,
      content.data ? "text" : "title",
      content.dateEdited
    );

    return sessionId;
  }

  private cleaning?: Promise<void>;
  private lastCleanup = 0;
  /**
   * Trims the history of every note to the limit of the user's plan without
   * blocking the caller. It runs at most once an hour and never twice at the
   * same time. Call it when the plan is known to be up to date.
   */
  cleanupInBackground() {
    if (this.cleaning || Date.now() - this.lastCleanup < CLEANUP_INTERVAL)
      return this.cleaning;

    this.lastCleanup = Date.now();
    this.cleaning = this.cleanup()
      .catch((e) => logger.error(e, "Failed to clean up note history"))
      .finally(() => (this.cleaning = undefined));
    return this.cleaning;
  }

  async cleanup() {
    await this.db.transaction(async (tx) => {
      await tidySetAside(tx);
      await tidySaves(tx);
    });

    const limit = await this.db.options.maxNoteVersions();
    if (!limit) return;

    await this.db.transaction(async (tx) => {
      const overLimit = sql`(
        SELECT id, sessionContentId FROM (
          SELECT id, sessionContentId, row_number() OVER (
            PARTITION BY noteId ORDER BY dateModified DESC
          ) AS position
          FROM notehistory WHERE id NOT LIKE ${SET_ASIDE_LIKE}
        ) WHERE position > ${limit}
      )`;

      // the contents have to go first, they are found through the sessions
      await sql`DELETE FROM sessioncontent WHERE id IN (
        SELECT sessionContentId FROM ${overLimit}
      )`.execute(tx.sql());
      await sql`DELETE FROM notehistory WHERE id IN (
        SELECT id FROM ${overLimit}
      )`.execute(tx.sql());
    });
  }

  async content(sessionId: string) {
    const session = await this.collection.get(sessionId);
    if (!session || isDeleted(session)) return;
    return await this.sessionContent.get(session.sessionContentId);
  }

  async session(sessionId: string) {
    const session = await this.collection.get(sessionId);
    if (!session || isDeleted(session)) return;
    return session;
  }

  async remove(sessionId: string) {
    const session = await this.collection.get(sessionId);
    if (!session || isDeleted(session)) return;
    if (isReceivedSession(sessionId)) {
      const dates = await this.db.transaction((tx) =>
        removeReceived(tx, sessionId)
      );
      await publishHistoryDeleted(this.db, { sessionId, dates });
      return;
    }
    await this._remove(session);
    await publishHistoryDeleted(this.db, {
      sessionId,
      until: session.dateModified
    });
  }

  async clearSessions(...noteIds: string[]) {
    await this.db.transaction(async (tx) => {
      const deletedIds = await tx
        .sql()
        .deleteFrom("notehistory")
        .where("noteId", "in", noteIds)
        .returning("sessionContentId as sessionContentId")
        .execute();
      await tx
        .sql()
        .deleteFrom("sessioncontent")
        .where(
          "id",
          "in",
          deletedIds.reduce((arr, item) => {
            if (item.sessionContentId && !arr.includes(item.sessionContentId))
              arr.push(item.sessionContentId);
            return arr;
          }, [] as string[])
        )
        .execute();
    });
    await publishHistoryDeleted(this.db, { noteIds });
  }

  private async _remove(session: { id: string; sessionContentId: string }) {
    await this.db.transaction(async (tx) => {
      await tx.noteHistory.collection.delete([session.id]);
      await tx.noteHistory.sessionContent.remove(session.sessionContentId);
    });
  }

  /**
   * DA fork: `shown` is the version as the user saw it. History sync may have
   * written a later state of it since, or removed it: what was seen is restored.
   * `decrypted` is its text, if the user has unlocked it to look at it.
   *
   * This changes a note's text, never whether it is locked: into one that is
   * locked by now, wherever that was done, any version goes encrypted, and with
   * the password the vault has now.
   */
  async restore(
    sessionId: string,
    shown?: Pick<ContentItem, "noteId" | "type" | "data" | "dateModified"> & {
      title?: string;
      decrypted?: NoteContent<false>;
    }
  ) {
    const stored = await this.collection.get(sessionId);
    const isSame =
      !!stored &&
      !isDeleted(stored) &&
      (!shown || stored.dateModified === shown.dateModified);
    const session = isSame ? stored : shown;
    if (!session) return;

    const content = isSame
      ? await this.sessionContent.get(stored.sessionContentId)
      : shown;
    const note = await this.db.notes.note(session.noteId);
    if (!note || !content) return;

    const { noteId: id } = session;
    const newSession = `${Date.now()}`;
    const title = content.title || undefined;
    const text = isCipher(content.data)
      ? shown?.decrypted || (await this.decrypt(content))
      : content.data && content.type
      ? { data: content.data, type: content.type }
      : { data: "<p></p>", type: "tiptap" as const };

    const isRestored = await this.db.transaction(async (tx) => {
      if ((await tx.content.findByNoteId(id))?.locked) return false;
      await tx.notes.add({ id, sessionId: newSession, title, content: text });
      return true;
    });
    if (isRestored) return;

    if (!this.db.vault.unlocked) throw new Error(VAULT_ERRORS.vaultLocked);
    await this.db.vault.saveOrFail({
      id,
      sessionId: newSession,
      content: text
    });
    if (title) await this.db.notes.add({ id, sessionId: newSession, title });
  }

  private async decrypt(content: Partial<NoteContent<boolean>>) {
    try {
      return await this.db.vault.decryptContent(content as NoteContent<true>);
    } catch (e) {
      if (Object.values(VAULT_ERRORS).includes((e as Error).message)) throw e;
      throw new Error(
        "This version doesn't open with the vault's password. If you just changed that, close the version and open it again. If it is from before an earlier change, unlock it here with the password of that time first."
      );
    }
  }

  // async all() {
  //   return this.getSessions(this.collection.indexer.indices);
  // }

  // private async getSessions(sessionIds: string[]): Promise<HistorySession[]> {
  //   const items = await this.collection.getItems(sessionIds);
  //   return Object.values(items).filter(
  //     (a) => !isDeleted(a)
  //   ) as HistorySession[];
  // }
}
