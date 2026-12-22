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
import { isCovered, parse, withoutBlockIds } from "./covered-versions.js";

const RECEIVED = "_received-";
/** As long as Notesnook's own editor goes on writing to one version. */
const PERIOD = 5 * 60 * 1000;

/** Whether a version came from another device, not from this one's editor. */
export function isReceivedSession(sessionId: string) {
  return sessionId.includes(RECEIVED);
}

/** A version of a locked note, encrypted with the vault's new password. */
export type Reencrypted = {
  session: HistorySession;
  original: string;
  data: SessionContentItem["data"];
};

type Received = {
  remote: ContentItem;
  local: ContentItem;
};

/**
 * "Fuller version history" (DA Config).
 *
 * Upstream makes versions only from edits in this device's own editor. This
 * also keeps the ones sync brings, so edits made on a phone have a history
 * here. A phone sends the note at every pause in typing, so there is one
 * version for each five minutes of it, as in Notesnook's own editor: more would
 * soon push all older ones over the plan's limit. The ID comes from the time of
 * the edit, so computers that received it make the same version.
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
  private titles = new Map<
    string,
    { previous: string; title: string; dateModified: number }
  >();
  private locked = new Set<string>();
  private toClear = new Set<string>();

  constructor(private readonly db: Database) {}

  private get enabled() {
    return !!this.db.options.daFullerHistory?.();
  }

  /** Only accepted rows reach here, after the merge transaction commits. */
  collect(
    type: string,
    remoteItems: MaybeDeletedItem<Item>[],
    localItems: Record<string, MaybeDeletedItem<Item> | undefined>,
    merged: (MaybeDeletedItem<Item> | undefined)[]
  ) {
    if (!this.enabled || (type !== "content" && type !== "note")) return;

    const applied = new Map(merged.map((item) => [item?.id, item]));
    for (const remote of remoteItems) {
      const local = localItems[remote.id];
      if (local && "localOnly" in local && local.localOnly) continue;
      const accepted = applied.get(remote.id) === remote;
      if (type === "note") {
        if (accepted) this.collectNote(remote, local);
      } else if (
        accepted &&
        !isDeleted(remote) &&
        isContent(remote) &&
        remote.locked &&
        (!local || isDeleted(local) || !isContent(local) || !local.locked)
      ) {
        this.locked.add(remote.noteId);
      } else if (
        local &&
        !isDeleted(local) &&
        !isDeleted(remote) &&
        isContent(local) &&
        isContent(remote) &&
        (accepted || local.locked === remote.locked)
      )
        this.received.push({ remote: { ...remote }, local: { ...local } });
    }
  }

  private collectNote(
    remote: MaybeDeletedItem<Item>,
    local: MaybeDeletedItem<Item> | undefined
  ) {
    if (isDeleted(remote)) {
      // A sync-off notice looks exactly like a permanent deletion.
      // Clear here only. The originating device publishes the appropriate marker.
      this.toClear.add(remote.id);
      return;
    }
    if (!local || isDeleted(local)) return;
    const { title, dateModified } = remote as Note;
    if (title && title !== (local as Note).title && !(local as Note).localOnly)
      this.titles.set(remote.id, {
        previous: this.titles.get(remote.id)?.previous ?? (local as Note).title,
        title,
        dateModified
      });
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
    if (sameData(remote.data, local.data)) return;

    const title = (await this.db.notes.collection.get(noteId))?.title || "";
    // what is replaced may itself have been received, and not be in history
    if (!(await isInHistory(this.db, noteId, local.data)))
      await this.add(noteId, local, this.titles.get(noteId)?.previous ?? title);
    const id = await this.add(noteId, remote, title);
    if (id) this.kept.set(noteId, id);
  }

  /** Returns the version's ID, unless there is a newer or a better one. */
  private async add(
    noteId: string,
    content: Pick<
      ContentItem,
      "data" | "type" | "locked" | "dateEdited" | "dateModified"
    >,
    title: string
  ) {
    const date = content.dateEdited || content.dateModified;
    const id = `${noteId}${RECEIVED}${Math.floor(date / PERIOD) * PERIOD}`;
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
    return await this.db.transaction(async (tx) => {
      const existing = await tx.noteHistory.collection.get(id);
      if (existing && existing.dateModified >= date)
        return existing.dateModified === date ? id : undefined;
      if (await isCovered(tx, noteId, content.data, date)) return;
      if (existing) {
        // a revision belongs to the text that was encrypted again
        const revisions = (await tx.kv().read("daHistoryRevisions")) || {};
        if (revisions[id]) {
          delete revisions[id];
          await tx.kv().write("daHistoryRevisions", revisions);
        }
      }
      // put() keeps the dates as they are, unlike upsert()
      await tx.noteHistory.sessionContent.collection.put([sessionContent]);
      await tx.noteHistory.collection.put([session]);
      return id;
    });
  }

  /**
   * Ends a fetch: a note's title and its content arrive apart, in any order,
   * so new titles are put with their versions here, and history that has to go
   * goes last.
   */
  async finish() {
    const { titles, kept, toClear, locked } = this;
    this.locked = new Set();
    this.titles = new Map();
    this.kept = new Map();
    this.toClear = new Set();
    if (!titles.size && !toClear.size && !locked.size) return;
    try {
      // Never use the time of receipt as a new deletion cutoff. Versions
      // created after the lock can already have arrived through a DA pack.
      for (const id of new Set([...toClear, ...locked])) {
        await this.db.transaction(async (tx) => {
          const note = await tx.notes.collection.get(id);
          if (note?.localOnly || (toClear.has(id) && note)) return;
          const rows = await tx.noteHistory.get(id).items();
          for (const row of rows) {
            if (!toClear.has(id)) {
              const content = await tx.noteHistory.sessionContent.get(
                row.sessionContentId
              );
              if (content && isCipher(content.data)) continue;
            }
            await tx.noteHistory.collection.delete([row.id]);
            await tx.noteHistory.sessionContent.remove(row.sessionContentId);
          }
        });
      }
      for (const [noteId, { title, dateModified }] of titles) {
        if (toClear.has(noteId) || locked.has(noteId)) continue;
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
    } catch (e) {
      this.logger.error(e, "Couldn't finish the received history");
    }
  }

  /**
   * After a change of vault password: a note's stored versions are encrypted
   * with the old one, which the history view would no longer open, and
   * restoring one would put old-password text into the note.
   */
  async reencrypt(
    noteId: string,
    oldPassword: string,
    newPassword: string
  ): Promise<Reencrypted[]> {
    if (!this.enabled) return [];
    const storage = this.db.storage();
    const versions: Reencrypted[] = [];
    for (const session of await this.db.noteHistory.get(noteId).items()) {
      const content = await this.db.noteHistory.sessionContent.get(
        session.sessionContentId
      );
      if (!content || !isCipher(content.data)) continue;
      let text;
      try {
        text = await storage.decrypt({ password: oldPassword }, content.data);
      } catch {
        // Already using the new password, or from an older vault.
        continue;
      }
      versions.push({
        session,
        original: content.data.cipher,
        data: await storage.encrypt({ password: newPassword }, text)
      });
    }
    return versions;
  }

  /** Stores them, in the transaction that changes the password. */
  static async replace(tx: Database, versions: Reencrypted[]) {
    if (!versions.length) return;
    const revisions = (await tx.kv().read("daHistoryRevisions")) || {};
    for (const { session, original, data } of versions) {
      const { sessionContentId, id } = session;
      const latest = await tx.noteHistory.sessionContent.get(sessionContentId);
      if (!latest || !isCipher(latest.data) || latest.data.cipher !== original)
        continue;
      await tx.noteHistory.sessionContent.collection.update(
        [sessionContentId],
        { data },
        { modify: false, sendEvent: false }
      );
      revisions[id] = {
        revision: (revisions[id]?.revision || 0) + 1,
        local: true
      };
    }
    await tx.kv().write("daHistoryRevisions", revisions);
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
    (version) =>
      !!version.data &&
      sameData(parse(version.data) as ContentItem["data"], data)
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
