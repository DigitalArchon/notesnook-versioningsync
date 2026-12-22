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
import { logger } from "../logger.js";
import {
  ContentItem,
  HistorySession,
  Item,
  MaybeDeletedItem,
  Note,
  SessionContentItem,
  isDeleted
} from "../types.js";
import { isCipher } from "../utils/crypto.js";
import { makeSessionContentId } from "../utils/id.js";

const RECEIVED = "_received-";

/** Whether a version came from another device, not from this one's editor. */
export function isReceivedSession(sessionId: string) {
  return sessionId.includes(RECEIVED);
}

type Received = {
  remote: ContentItem;
  local: ContentItem;
};

/**
 * "Fuller version history" (DA Config).
 *
 * Upstream makes versions only from edits in this device's own editor. This
 * also keeps the ones sync brings, so edits made on a phone have a history
 * here. A received version's ID comes from the synced version itself, so two
 * computers that received the same edit make the same one.
 *
 * It also makes history follow a note that is locked or permanently deleted on
 * another device (upstream clears history only on the device that did it), and
 * keeps versions of locked notes readable after a change of vault password.
 *
 * Versions are ordinary rows of upstream's history tables, localOnly as all of
 * them are: none is ever sent to Notesnook's server, and the plan's limit on
 * versions counts them.
 */
export class ReceivedHistory {
  private readonly logger = logger.scope("ReceivedHistory");
  private received: Received[] = [];
  /** The incoming versions kept in this fetch: note ID to session ID. */
  private kept = new Map<string, string>();
  private titles = new Map<string, { title: string; dateModified: number }>();
  private toClear = new Set<string>();

  constructor(private readonly db: Database) {}

  private get enabled() {
    return !!this.db.options.daFullerHistory?.();
  }

  /**
   * Notes what a chunk of incoming items is about to change. Called while
   * merging, before anything is written: it only looks.
   */
  collect(
    type: string,
    remoteItems: MaybeDeletedItem<Item>[],
    localItems: Record<string, MaybeDeletedItem<Item> | undefined>
  ) {
    if (!this.enabled || (type !== "content" && type !== "note")) return;

    for (const remote of remoteItems) {
      const local = localItems[remote.id];
      if (type === "note") this.collectNote(remote, local);
      else if (
        local &&
        !isDeleted(local) &&
        !isDeleted(remote) &&
        isContent(local) &&
        isContent(remote) &&
        !local.localOnly
      )
        this.received.push({ remote: { ...remote }, local: { ...local } });
    }
  }

  private collectNote(
    remote: MaybeDeletedItem<Item>,
    local: MaybeDeletedItem<Item> | undefined
  ) {
    if (isDeleted(remote)) {
      // deleted for good on another device: its history goes too
      if (local) this.toClear.add(remote.id);
      return;
    }
    if (!local || isDeleted(local)) return;
    const { title, dateModified } = remote as Note;
    if (title && title !== (local as Note).title && !(local as Note).localOnly)
      this.titles.set(remote.id, { title, dateModified });
  }

  /** Keeps the versions of the last chunk. Called once it has been written. */
  async save() {
    const received = this.received;
    this.received = [];
    for (const { remote, local } of received) {
      try {
        await this.keep(remote, local);
      } catch (e) {
        // history must never stop a sync
        this.logger.error(e, "Couldn't keep a received version", {
          noteId: remote.noteId
        });
      }
    }
  }

  private async keep(remote: ContentItem, local: ContentItem) {
    const { noteId } = remote;
    if (remote.locked && !local.locked) {
      this.toClear.add(noteId);
      return;
    }
    if (sameData(remote.data, local.data)) return;

    const title = (await this.db.notes.collection.get(noteId))?.title || "";
    // what is replaced may itself have been received, and not be in history
    if (!(await isInHistory(this.db, noteId, local.data)))
      await this.add(noteId, local, title);
    this.kept.set(noteId, await this.add(noteId, remote, title));
  }

  private async add(
    noteId: string,
    content: Pick<
      ContentItem,
      "data" | "type" | "locked" | "dateEdited" | "dateModified"
    >,
    title: string
  ) {
    const id = `${noteId}${RECEIVED}${content.dateModified}`;
    if (await this.db.noteHistory.collection.exists(id)) return id;

    const date = content.dateEdited || content.dateModified;
    const session: HistorySession = {
      type: "session",
      id,
      sessionContentId: makeSessionContentId(id),
      noteId,
      dateCreated: date,
      dateModified: date,
      localOnly: true,
      locked: !!content.locked
    };
    const sessionContent: SessionContentItem = {
      type: "sessioncontent",
      id: session.sessionContentId,
      data: content.data,
      contentType: content.type,
      title,
      compressed: false,
      localOnly: true,
      locked: !!content.locked,
      dateCreated: date,
      dateModified: date
    };
    // put() keeps the dates as they are, unlike upsert()
    await this.db.noteHistory.sessionContent.collection.put([sessionContent]);
    await this.db.noteHistory.collection.put([session]);
    return id;
  }

  /**
   * Ends a fetch: a note's title and its content arrive apart, in any order,
   * so new titles are put with their versions here, and history that has to go
   * goes last.
   */
  async finish() {
    const { titles, kept, toClear } = this;
    this.titles = new Map();
    this.kept = new Map();
    this.toClear = new Set();
    if (!titles.size && !toClear.size) return;
    try {
      for (const [noteId, { title, dateModified }] of titles) {
        if (toClear.has(noteId)) continue;
        const sessionId = kept.get(noteId);
        if (sessionId)
          await this.db.noteHistory.sessionContent.collection.update(
            [makeSessionContentId(sessionId)],
            { title },
            { modify: false, sendEvent: false }
          );
        else {
          const content = await this.db.content.findByNoteId(noteId);
          if (content)
            await this.add(
              noteId,
              { ...content, dateEdited: dateModified, dateModified },
              title
            );
        }
      }
      if (toClear.size) await this.db.noteHistory.clearSessions(...toClear);
    } catch (e) {
      this.logger.error(e, "Couldn't finish the received history");
    }
  }

  /**
   * After a change of vault password: a note's stored versions are encrypted
   * with the old one, which the history view would no longer open, and
   * restoring one would put old-password text into the note.
   */
  async changeVaultPassword(
    noteId: string,
    oldPassword: string,
    newPassword: string
  ) {
    if (!this.enabled) return;
    const storage = this.db.storage();
    const { collection } = this.db.noteHistory.sessionContent;
    for (const session of await this.db.noteHistory.get(noteId).items()) {
      const content = await this.db.noteHistory.sessionContent.get(
        session.sessionContentId
      );
      if (!content || !isCipher(content.data)) continue;
      try {
        const text = await storage.decrypt(
          { password: oldPassword },
          content.data
        );
        await collection.update(
          [session.sessionContentId],
          { data: await storage.encrypt({ password: newPassword }, text) },
          { modify: false, sendEvent: false }
        );
      } catch {
        // made with the new password already, or with one from before the old
      }
    }
  }
}

/** Whether one of the note's latest versions has this very content. */
export async function isInHistory(
  db: Database,
  noteId: string,
  data: ContentItem["data"]
) {
  const latest = await db
    .sql()
    .selectFrom("notehistory")
    .innerJoin(
      "sessioncontent",
      "sessioncontent.id",
      "notehistory.sessionContentId"
    )
    .where("notehistory.noteId", "==", noteId)
    .orderBy("notehistory.dateModified", "desc")
    .limit(10)
    .select("sessioncontent.data")
    .execute();
  return latest.some(
    (version) => !!version.data && sameData(parse(version.data), data)
  );
}

function isContent(item: Item): item is ContentItem {
  return item.type === "tiptap" && !!(item as ContentItem).data;
}

function sameData(a: ContentItem["data"], b: ContentItem["data"]) {
  if (isCipher(a) || isCipher(b))
    return isCipher(a) && isCipher(b) && a.cipher === b.cipher;
  return withoutBlockIds(a) === withoutBlockIds(b);
}

/** Core gives paragraphs IDs as it stores a note, but not in its versions. */
function withoutBlockIds(html: string) {
  return html.replace(/ data-block-id="[^"]*"/g, "");
}

/** Encrypted content is stored as JSON. */
function parse(data: ContentItem["data"]): ContentItem["data"] {
  if (typeof data !== "string" || !data.startsWith("{")) return data;
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}
