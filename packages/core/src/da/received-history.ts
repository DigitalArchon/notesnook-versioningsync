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
  Item,
  MaybeDeletedItem,
  Note,
  isDeleted
} from "../types.js";
import { isCipher } from "../utils/crypto.js";
import { makeSessionContentId } from "../utils/id.js";
import { isCovered } from "./covered-versions.js";
import {
  Revisions,
  findReceived,
  placeReceived,
  SET_ASIDE_LIKE,
  receivedId
} from "./received-versions.js";
import { parse, sameData } from "./version-text.js";

/** An edit and a new title saved together have times a little apart. */
const TOGETHER = 100;

type Received = {
  remote: ContentItem;
  local: ContentItem;
};

const beingReceived = new WeakMap<Database, Set<string>>();
/** Whether a note's text has come in a fetch that can still bring its title. */
export const isBeingReceived = (db: Database, noteId: string) =>
  !!beingReceived.get(db)?.has(noteId);

/**
 * "Fuller version history" (DA Config).
 *
 * Upstream makes versions only from edits in this device's own editor. This
 * also keeps the ones sync brings, so edits made on a phone have a history
 * here. A phone sends the note at every pause in typing, so there is one
 * version for each five minutes of it, as in Notesnook's own editor: more would
 * soon push all older ones over the plan's limit (see received-versions).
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
  /** The incoming edits kept in this fetch: note ID to the time of the edit. */
  private kept = new Map<string, number>();
  private titles = new Map<
    string,
    { previous: string; title: string; date: number }
  >();

  constructor(private readonly db: Database) {
    beingReceived.set(db, new Set());
  }

  private get enabled() {
    return !!this.db.options.daFullerHistory?.();
  }

  /**
   * Notes that were locked or deleted elsewhere, whose versions here have to go.
   * Written down along with what came, as the app can end before `finish`.
   */
  async noteToClear(
    tx: Database,
    remoteItems: MaybeDeletedItem<Item>[],
    localItems: Record<string, MaybeDeletedItem<Item> | undefined>,
    merged: (MaybeDeletedItem<Item> | undefined)[]
  ) {
    if (!this.enabled) return;
    const locked = new Set<string>();
    const deleted = new Set<string>();
    const applied = new Map(merged.map((item) => [item?.id, item]));
    for (const remote of remoteItems) {
      const local = localItems[remote.id];
      if (applied.get(remote.id) !== remote || isLocalOnly(local)) continue;
      // A sync-off notice looks exactly like a permanent deletion.
      // Clear here only. The originating device publishes the appropriate marker.
      if (isDeleted(remote)) deleted.add(remote.id);
      else if (isNewlyLocked(remote, local)) locked.add(remote.noteId);
    }
    if (!locked.size && !deleted.size) return;
    const known = await tx.kv().read("daHistoryToClear");
    await tx.kv().write("daHistoryToClear", {
      locked: [...new Set([...(known?.locked || []), ...locked])],
      deleted: [...new Set([...(known?.deleted || []), ...deleted])]
    });
  }

  /** What was written, and texts older than the ones here: once that is done. */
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
      if (isLocalOnly(local)) continue;
      const accepted = applied.get(remote.id) === remote;
      if (type === "note") {
        if (accepted) this.collectNote(remote, local);
      } else if (accepted && isNewlyLocked(remote, local)) {
        // its versions go: see noteToClear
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
    if (isDeleted(remote) || !local || isDeleted(local)) return;
    const { title, dateEdited, dateModified } = remote as Note;
    const before = local as Note;
    if (!title || title === before.title || before.localOnly) return;
    this.titles.set(remote.id, {
      previous: this.titles.get(remote.id)?.previous ?? before.title,
      title,
      // the time of the edit: a pin, say, changes only the other one
      date: dateEdited > before.dateEdited ? dateEdited : dateModified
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
    beingReceived.get(this.db)?.add(noteId);
    // what is replaced may itself have been received, and not be in history
    await keepInHistory(
      this.db,
      local,
      this.titles.get(noteId)?.previous ?? title
    );
    if (await addReceived(this.db, remote, title))
      this.kept.set(noteId, editedAt(remote));
  }

  private async setTitle(noteId: string, date: number, title: string) {
    const id = await findReceived(this.db, receivedId(noteId, date), date);
    if (id)
      await this.db.noteHistory.sessionContent.collection.update(
        [makeSessionContentId(id)],
        { title },
        // or its date is lost
        { modify: false, sendEvent: false }
      );
  }

  /**
   * Ends a fetch: a note's title and its content arrive apart, in any order,
   * so new titles are put with their versions here, and history that has to go
   * goes last.
   */
  async finish() {
    const noteIds = beingReceived.get(this.db);
    const finished = [...(noteIds || [])];
    try {
      await this.finishHistory();
    } finally {
      for (const noteId of finished) noteIds?.delete(noteId);
    }
  }

  private async finishHistory() {
    const { titles, kept } = this;
    this.titles = new Map();
    this.kept = new Map();
    if (!this.enabled) return;
    const noted = await this.db.kv().read("daHistoryToClear");
    if (!titles.size && !noted) return;
    const toClear = new Set(noted?.deleted);
    const locked = new Set(noted?.locked);
    try {
      // Never use the time of receipt as a new deletion cutoff. Versions
      // created after the lock can already have arrived through a DA pack.
      for (const id of new Set([...toClear, ...locked])) {
        await this.db.transaction(async (tx) => {
          const note = await tx.notes.collection.get(id);
          if (note?.localOnly || (toClear.has(id) && note)) return;
          // unlocked since, if the app ended in between
          if (note && !(await tx.content.findByNoteId(id))?.locked) return;
          const rows = await tx.noteHistory.all(id).items();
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
      if (noted) await this.db.kv().delete("daHistoryToClear");
      for (const [noteId, { previous, title, date }] of titles) {
        if (toClear.has(noteId) || locked.has(noteId)) continue;
        const edited = kept.get(noteId);
        if (edited !== undefined && edited + TOGETHER >= date) {
          await this.setTitle(noteId, edited, title);
          continue;
        }
        // the note was given its title after its text: another version
        if (edited !== undefined) await this.setTitle(noteId, edited, previous);
        const content = await this.db.content.findByNoteId(noteId);
        if (content)
          await addReceived(
            this.db,
            { ...content, noteId, dateEdited: date, dateModified: date },
            title
          );
      }
    } catch (e) {
      this.logger.error(e, "Couldn't finish the received history");
    }
  }
}

type Text = Pick<
  ContentItem,
  "noteId" | "data" | "type" | "locked" | "dateEdited" | "dateModified"
>;

/** Tells whether this made a version: there can be no need for one. */
async function addReceived(db: Database, content: Text, title: string) {
  const { noteId, data, type } = content;
  const date = editedAt(content);
  const id = receivedId(noteId, date);
  const locked = !!content.locked;
  const version = { noteId, date, data, type, title, locked };
  return await db.transaction(async (tx) => {
    if (await findReceived(tx, id, date)) return false;
    if (await isCovered(tx, version)) return false;
    const revisions = await Revisions.load(tx);
    const placed = await placeReceived(tx, revisions, id, version);
    await revisions.save(tx);
    return !!placed;
  });
}

/** Makes a version of a text about to be replaced, unless there is one. */
export async function keepInHistory(db: Database, content: Text, title = "") {
  if (!(await isInHistory(db, content.noteId, content.data)))
    await addReceived(db, content, title);
}

/** Whether one of the note's latest versions has this very content. */
export async function isInHistory(
  db: Database,
  noteId: string,
  data: ContentItem["data"],
  title?: string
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
    .$if(title !== undefined, (q) =>
      q
        .where("sessioncontent.title", "==", title!)
        .where("notehistory.id", "not like", SET_ASIDE_LIKE)
    )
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

const isLocalOnly = (item: MaybeDeletedItem<Item> | undefined) =>
  !!item && "localOnly" in item && !!item.localOnly;

function isNewlyLocked(
  remote: MaybeDeletedItem<Item>,
  local: MaybeDeletedItem<Item> | undefined
): remote is ContentItem {
  if (isDeleted(remote) || !isContent(remote) || !remote.locked) return false;
  return !local || isDeleted(local) || !isContent(local) || !local.locked;
}

function isContent(item: Item): item is ContentItem {
  return item.type === "tiptap" && !!(item as ContentItem).data;
}

/** When, to the millisecond: this also tells whose edit it is. */
const editedAt = ({
  dateEdited,
  dateModified
}: Pick<ContentItem, "dateEdited" | "dateModified">) =>
  dateEdited || dateModified;
