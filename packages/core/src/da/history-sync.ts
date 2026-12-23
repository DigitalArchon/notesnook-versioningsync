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

import { Mutex } from "async-mutex";
import type { ExpressionBuilder } from "@streetwriters/kysely";
import type Database from "../api/index.js";
import type { DatabaseSchema } from "../database/index.js";
import { logger } from "../logger.js";
import { ContentType, HistorySession, SessionContentItem } from "../types.js";
import { isCipher } from "../utils/crypto.js";
import { sameData } from "./version-text.js";
import { makeSessionContentId } from "../utils/id.js";
import {
  Compared,
  dropCovered,
  isCovered,
  takeBack
} from "./covered-versions.js";
import {
  recordHistoryDeletions,
  recordedHistoryDeletions
} from "./history-deletions.js";
import { noteOf } from "./history-events.js";
import { deviceOfSession, globalVersionId, FROM } from "./history-ids.js";
import {
  IncompletePackError,
  Marker,
  PackKey,
  PackedVersion,
  UnknownKeyError,
  accountFolder,
  derivePackKey,
  openPack,
  sealPack
} from "./history-pack.js";
import {
  Revisions,
  besideReceived,
  findReceived,
  isReceivedSession,
  isSetAside,
  placeReceived,
  readReceived,
  setAsideFor,
  writeReceived
} from "./received-versions.js";
import { isBeingReceived } from "./received-history.js";
import { addSaves, areSaves, savesOf } from "./version-saves.js";

const MAX_PACK_VERSIONS = 200;
const MAX_PACK_BYTES = 2 * 1024 * 1024;
/** What an edit can need from its date to being written, with some to spare. */
const OVERLAP = 60 * 1000;

/**
 * What carries packs between the user's computers: a folder some tool keeps the
 * same on all of them, or a connection. Each computer writes only to a place of
 * its own, so nothing here can conflict.
 */
export interface HistoryTransport {
  stop?(): void;
  /** Every computer's packs, this one's among them. */
  list(account: string): Promise<{ device: string; name: string }[]>;
  read(account: string, device: string, name: string): Promise<Uint8Array>;
  /** Writes one of this computer's packs, whole or not at all. */
  write(account: string, name: string, bytes: Uint8Array): Promise<void>;
  remove(account: string, name: string): Promise<void>;
}

export type HistorySyncDevice = { id: string; name: string };

/** Something small that goes along: AI access rules. Merging is its own affair. */
export type SharedRecords = {
  all(): { clock: number }[];
  merge(records: unknown[]): void | Promise<void>;
};

export type HistorySyncResult = {
  /** Versions that came from other computers in this run. */
  received: number;
  /** Versions removed by peer deletions, a withdrawal, or as they came twice. */
  removed: number;
  /** Versions written for the others in this run. */
  sent: number;
  /** Packs that couldn't be read yet: tried again in the next run. */
  waiting: number;
  /** Packs made with a key this account doesn't have (any more). */
  unreadable: number;
  devices: HistorySyncDevice[];
};

type State = {
  device: string;
  /** Original edit dates and payload revisions are independent. */
  publishedRevisions?: Record<string, number>;
  /** Withdrawals only last while their author's pack is present. */
  withdrawn?: string[];
  peerWithdrawals?: Record<string, string[]>;
  /** A withdrawal has ended: what it kept out of packs already read is wanted. */
  readAgain?: boolean;
  /** Whether packs were read by a build that takes versions with a title only. */
  takesTitles?: true;
  /** Notes that were local-only or deleted here when a pack was read. */
  skipped?: Record<string, string[]>;
  /** Notes that were locked here when a pack with readable versions was read. */
  unread?: Record<string, string[]>;
  /**
   * Received versions in others' packs, with their dates and revisions: once is
   * enough. Earlier builds, where the date was in the ID, have revisions only.
   */
  held?: Record<string, Record<string, number | [number, number]>>;
  published: Record<string, number>;
  packs: { name: string; keyId: string; ids: string[]; hasMarkers?: true }[];
  /** Which markers this computer's marker pack has. */
  publishedMarkers?: string;
  /** Legacy true means the access records might still need to be applied. */
  read: Record<string, true | "complete">;
  markers: Marker[];
  names: Record<string, string>;
};

/**
 * Version history kept the same on the user's computers. Each writes its
 * versions, and what it deleted, into packs of its own, and takes in the
 * others'. Normally a version is published only by its author. A computer
 * changing the vault password can also publish a newer locked payload.
 * A deletion marker always wins. Nothing missing or unreadable is ever taken as
 * deleted.
 *
 * Every row stays localOnly: none of this goes through Notesnook's server.
 */
export class HistorySync {
  private readonly logger = logger.scope("HistorySync");
  private readonly mutex = new Mutex();
  private stopped = false;
  /** How many of the recorded deletions this run has taken up. */
  private recorded = 0;
  private userId?: string;
  /** Until when received versions have been compared with computers' own. */
  private comparedUntil = 0;
  private readonly cancelled = new Error("History sync stopped.");

  private async check() {
    if (this.stopped) throw this.cancelled;
    const user = await this.db.user.getUser();
    if (this.stopped || !user || user.id !== this.userId) throw this.cancelled;
  }

  constructor(
    private readonly db: Database,
    private readonly transport: HistoryTransport,
    private readonly device: HistorySyncDevice,
    private readonly shared?: SharedRecords
  ) {
    if (!/^[a-z0-9]{8,32}$/.test(device.id))
      throw new Error(
        "A computer's ID is 8 to 32 lowercase letters and digits."
      );
    recordHistoryDeletions(db, device.id);
  }

  /** Deletions go on being recorded: see history-deletions. */
  stop() {
    this.stopped = true;
    this.transport.stop?.();
  }

  /** Takes in what is new from the other computers, then writes what is new here. */
  run(): Promise<HistorySyncResult | undefined> {
    return this.mutex
      .runExclusive(async () => {
        const user = await this.db.user.getUser();
        if (this.stopped || !user || (this.userId && this.userId !== user.id))
          return;
        this.userId = user.id;
        const accountKeys = await this.db.user.getDataEncryptionKeys();
        if (!accountKeys?.length) return;

        const account = await accountFolder(user.id);
        const newest = accountKeys.reduce((a, b) =>
          b.version > a.version ? b : a
        );
        const key = await derivePackKey(newest.key);
        const keys = await Promise.all(
          accountKeys.map((k) => (k === newest ? key : derivePackKey(k.key)))
        );

        const state = await this.load();
        const deleted = await recordedHistoryDeletions(this.db);
        addMarkers(state.markers, deleted);
        this.recorded = deleted.length;
        await this.check();
        const pulled = await this.pull(state, account, keys);
        await this.check();
        const removed = pulled.removed + (await this.applyMarkers(state));
        await this.check();
        if (pulled.received) await this.db.noteHistory.cleanup();
        const sent = await this.push(state, account, key);
        return {
          ...pulled,
          removed,
          sent,
          devices: Object.entries(state.names).map(([id, name]) => ({
            id,
            name
          }))
        };
      })
      .catch((error) => {
        if (error !== this.cancelled && !this.stopped) throw error;
        return undefined;
      });
  }

  async deviceNames(): Promise<Record<string, string>> {
    return (await this.load()).names;
  }

  private async load(): Promise<State> {
    const state = (await this.db.kv().read("daHistorySync")) as
      | State
      | undefined;
    // a home folder copied to another computer: what it published isn't ours
    if (state?.device === this.device.id) {
      if (!state.takesTitles) state.readAgain = state.takesTitles = true;
      return state;
    }
    return {
      device: this.device.id,
      takesTitles: true,
      published: {},
      packs: [],
      read: {},
      markers: state?.markers || [],
      names: state?.names || {}
    };
  }

  private async save(state: State) {
    await this.check();
    await this.db.transaction(async (tx) => {
      await tx.kv().write("daHistorySync", state);
      if (!this.recorded) return;
      const all = (await tx.kv().read("daHistoryDeletions")) || [];
      await tx.kv().write("daHistoryDeletions", all.slice(this.recorded));
    });
    this.recorded = 0;
  }

  private globalId = (rowId: string) => globalVersionId(rowId, this.device.id);

  private rowId(globalId: string) {
    return globalId.replace(`${FROM}${this.device.id}-`, "_");
  }

  private async pull(state: State, account: string, keys: PackKey[]) {
    const result = { received: 0, removed: 0, waiting: 0, unreadable: 0 };
    const listed = await this.transport.list(account);
    await this.check();
    const present = new Set(listed.map((p) => `${p.device}/${p.name}`));
    const peers = (state.peerWithdrawals ??= {});
    const skipped = (state.skipped ??= {});
    const unread = (state.unread ??= {});
    const held = (state.held ??= {});
    const before = new Set(Object.values(peers).flat());
    for (const known of [state.read, peers, skipped, unread, held])
      for (const path of Object.keys(known))
        if (!present.has(path)) delete known[path];
    if (state.readAgain) state.read = {};
    delete state.readAgain;
    // a note skipped in a pack may be back by now, as ordinary sync and this
    // one arrive in any order; and one that was locked may be unlocked
    for (const [paths, find] of [
      [skipped, excludedNotes],
      [unread, lockedNotes]
    ] as const)
      for (const [path, ids] of Object.entries(paths)) {
        if ((await find(this.db, ids)).size === ids.length) continue;
        delete paths[path];
        delete state.read[path];
      }
    // A folder change, switching to Tor, or a lost pack invalidates the
    // publication record. Only reconcile after a successful listing.
    state.packs = state.packs.filter((pack) => {
      if (present.has(`${this.device.id}/${pack.name}`)) return true;
      for (const id of pack.ids) delete state.published[id];
      if (pack.hasMarkers) state.publishedMarkers = undefined;
      return false;
    });
    const own = new Set(state.packs.map((pack) => pack.name));
    // what was typed here since the last run can cover received versions; in the
    // first, any can: its version may have come while this was off
    const now = Date.now();
    result.removed += await this.dropCovered(state, {
      since: this.comparedUntil - OVERLAP
    });
    this.comparedUntil = now;

    for (const { device, name } of listed) {
      const path = `${device}/${name}`;
      const isOwn = device === this.device.id;
      if (
        state.read[path] === "complete" ||
        (state.read[path] && !this.shared) ||
        (isOwn && own.has(name))
      )
        continue;
      await this.check();
      try {
        const bytes = await this.transport.read(account, device, name);
        const pack = await openPack(bytes, name, device, account, keys);
        await this.check();
        const versions = pack.versions.filter((v) => isValid(v, device));
        addMarkers(state.markers, pack.markers);
        if (!isOwn && pack.access) await this.shared?.merge(pack.access);
        if (pack.withdrawn?.length) {
          if (isOwn)
            state.withdrawn = [
              ...new Set([...(state.withdrawn || []), ...pack.withdrawn])
            ];
          else peers[path] = pack.withdrawn;
        }
        const left = { skipped: new Set<string>(), unread: new Set<string>() };
        // first the versions that computers made: they can cover received ones
        const [received, made] = [true, false].map((isReceived) =>
          versions.filter((v) => isReceivedSession(v.id) === isReceived)
        );
        result.received += await this.takeIn(made, state, isOwn, left);
        for (const batch of chunks(made, 100))
          result.removed += await this.dropCovered(state, {
            versionIds: batch.map((v) => this.rowId(v.id))
          });
        result.received += await this.takeInReceived(
          received,
          state,
          device,
          left
        );
        if (isOwn)
          // written by this computer before it signed out, or just before it
          // stopped: it goes on from there
          state.packs.push({
            name,
            keyId: "",
            ids: versions.map((v) => this.rowId(v.id)),
            ...(pack.markers.length ||
            pack.access?.length ||
            pack.withdrawn?.length
              ? { hasMarkers: true as const }
              : {})
          });
        else {
          state.read[path] =
            pack.access?.length && !this.shared ? true : "complete";
          if (left.skipped.size) skipped[path] = [...left.skipped];
          if (left.unread.size) unread[path] = [...left.unread];
          if (received.length)
            held[path] = Object.fromEntries(
              received.map((v) => [v.id, [v.dateModified, v.revision || 0]])
            );
          state.names[device] = pack.device.name;
        }
      } catch (e) {
        if (e === this.cancelled) throw e;
        if (e instanceof UnknownKeyError) result.unreadable++;
        else {
          result.waiting++;
          if (!(e instanceof IncompletePackError))
            this.logger.error(e, "Couldn't read a pack", { path });
        }
      }
    }

    const after = new Set(Object.values(peers).flat());
    if ([...before].some((id) => !after.has(id))) state.readAgain = true;
    await this.save(state);
    return result;
  }

  /** Returns how many went. */
  private async dropCovered(state: State, compared: Compared) {
    const dropped = await dropCovered(this.db, compared, () => {
      if (this.stopped) throw this.cancelled;
    });
    // another computer may have an earlier text of the same five minutes, that
    // was left alone for the one now gone
    for (const [path, versions] of Object.entries(state.held || {}))
      if (dropped.some((id) => id in versions)) delete state.read[path];
    return dropped.length;
  }

  /** Versions made on a computer: an ID stands for one, the latest state holds. */
  private async takeIn(
    versions: PackedVersion[],
    state: State,
    isOwn: boolean,
    left: { skipped: Set<string>; unread: Set<string> }
  ) {
    let taken = 0;
    for (const batch of chunks(versions, 100)) {
      await this.check();
      taken += await this.db.transaction(async (tx) => {
        const revisions = await Revisions.load(tx);
        const ids = batch.map((v) => this.rowId(v.id));
        // the same version may be here as if made here: in a home folder copied
        // from its computer, or a backup of it restored
        const here = await tx.noteHistory.collection.records([
          ...ids,
          ...ids.map(withoutDevice)
        ]);
        const isWanted = await this.wanted(tx, batch, state, isOwn, left);
        const sessions: HistorySession[] = [];
        const contents: SessionContentItem[] = [];
        for (const version of batch) {
          const id = this.rowId(version.id);
          if (!isWanted(version)) continue;
          const revision = version.revision || 0;
          const existing = here[id];
          if (
            existing &&
            (existing.dateModified > version.dateModified ||
              (existing.dateModified === version.dateModified &&
                revisions.of(id) >= revision))
          )
            continue;
          const twin = here[withoutDevice(id)];
          const isTwin =
            !existing && twin && twin.dateModified === version.dateModified;
          if (areSaves(version.saves))
            await addSaves(tx, isTwin ? twin.id : id, version.saves);
          if (isTwin) continue;
          revisions.set(id, revision ? { revision, local: isOwn } : undefined);
          const common = {
            dateCreated: version.dateCreated,
            dateModified: version.dateModified,
            locked: version.locked,
            localOnly: true
          };
          sessions.push({
            ...common,
            type: "session",
            id,
            sessionContentId: makeSessionContentId(id),
            noteId: version.noteId
          });
          contents.push({
            ...common,
            type: "sessioncontent",
            id: makeSessionContentId(id),
            title: version.title,
            contentType: version.type as ContentType,
            data: version.data as SessionContentItem["data"],
            compressed: false
          });
        }
        await tx.noteHistory.sessionContent.collection.put(contents);
        await tx.noteHistory.collection.put(sessions);
        await revisions.save(tx);
        if (this.stopped) throw this.cancelled;
        return sessions.length;
      });
    }
    return taken;
  }

  /** Received versions: an ID stands for five minutes, with one edit or more. */
  private async takeInReceived(
    versions: PackedVersion[],
    state: State,
    device: string,
    left: { skipped: Set<string>; unread: Set<string> }
  ) {
    const isOwn = device === this.device.id;
    // Two computers can have one edit with another title, if one of them didn't
    // hear of a title in between, or with another text, if two devices made it at
    // the same moment: of those that publish it, the first by ID holds.
    const publishers = (id: string) => [
      ...(id in state.published ? [this.device.id] : []),
      ...Object.entries(state.held || {})
        .filter(([, pack]) => id in pack)
        .map(([path]) => path.split("/")[0])
    ];
    let taken = 0;
    for (const batch of chunks(versions, 100)) {
      await this.check();
      taken += await this.db.transaction(async (tx) => {
        const revisions = await Revisions.load(tx);
        const isWanted = await this.wanted(tx, batch, state, isOwn, left);
        let count = 0;
        for (const packed of batch) {
          if (!isWanted(packed)) continue;
          const { id, noteId, dateModified: date, title, locked } = packed;
          const version = {
            noteId,
            date,
            title,
            locked,
            data: packed.data as SessionContentItem["data"],
            type: packed.type as ContentType
          };
          const revision = packed.revision || 0;
          const existing = await findReceived(tx, id, date);
          if (existing) {
            const difference = revision - revisions.of(existing);
            if (difference < 0) continue;
            if (!difference) {
              const here = await readReceived(tx, existing);
              if (!here || isOwn || publishers(id).some((o) => o <= device))
                continue;
              // each computer encrypted it again, for a new vault password
              const isSameEdit =
                revision > 0 && isCipher(here.data) && isCipher(version.data);
              const distinct =
                !isSameEdit && !sameData(here.data, version.data);
              if (!distinct && here.title === title) continue;
              // Two devices made an edit at the very same moment: the one
              // replaced becomes a version beside it, with an ID that is the
              // same on every computer that does this.
              if (distinct) {
                const beside = besideReceived(here);
                await writeReceived(tx, beside, here);
                revisions.copy(existing, beside);
                count++;
              }
              await writeReceived(
                tx,
                existing,
                isSameEdit ? { ...here, title } : version
              );
              if (existing === id) count++;
              continue;
            }
            await writeReceived(tx, existing, version);
          } else if (await isCovered(tx, version)) continue;
          const placed =
            existing || (await placeReceived(tx, revisions, id, version));
          if (!placed) continue;
          revisions.set(
            placed,
            revision ? { revision, local: isOwn } : undefined
          );
          if (placed === id) count++;
        }
        await revisions.save(tx);
        if (this.stopped) throw this.cancelled;
        return count;
      });
    }
    return taken;
  }

  /** Tells whether a version may be here, and notes which ones aren't for now. */
  private async wanted(
    tx: Database,
    versions: PackedVersion[],
    state: State,
    isOwn: boolean,
    left: { skipped: Set<string>; unread: Set<string> }
  ) {
    const isDeleted = deletions(state.markers);
    const noteIds = versions.map((version) => version.noteId);
    const locked = await lockedNotes(tx, noteIds);
    const excluded = await excludedNotes(tx, noteIds);
    return ({
      id,
      noteId,
      dateModified,
      revision,
      ...version
    }: PackedVersion) => {
      if (excluded.has(noteId)) {
        left.skipped.add(noteId);
        return false;
      }
      if (isOwn) {
        const row = this.rowId(id);
        state.published[row] = dateModified;
        (state.publishedRevisions ??= {})[row] = revision || 0;
      }
      if (isDeleted(id, noteId, dateModified)) return false;
      // a note locked here keeps no readable version, wherever it was made
      if (locked.has(noteId) && !version.locked) {
        left.unread.add(noteId);
        return false;
      }
      return true;
    };
  }

  /** Deletes here what a marker, from any computer, says is deleted. */
  private async applyMarkers(state: State) {
    let count = 0;
    const withdrawn = new Set(
      Object.values(state.peerWithdrawals || {}).flat()
    );
    const isDeleted = deletions(state.markers);
    const markers = [
      ...state.markers,
      ...[...withdrawn].map((withdraw) => ({ withdraw }))
    ];
    for (const batch of chunks(markers, 50)) {
      await this.check();
      count += await this.db.transaction(async (tx) => {
        const candidates = await tx
          .sql()
          .selectFrom("notehistory")
          .where((eb) =>
            eb.or(
              batch.map((m) =>
                "withdraw" in m
                  ? eb("noteId", "==", m.withdraw)
                  : m.version
                  ? isVersion(eb, this.rowId(m.version), m)
                  : eb.and([
                      eb("noteId", "==", m.noteId || ""),
                      eb("dateModified", "<=", m.at)
                    ])
              )
            )
          )
          .where(
            "noteId",
            "not in",
            tx
              .sql()
              .selectFrom("notes")
              .where("localOnly", "==", true)
              .select("id")
          )
          .select(["id", "sessionContentId", "noteId", "dateModified"])
          .execute();
        // A withdrawal retracts imported copies. It must not erase edits
        // made on this computer while it was offline.
        const doomed = candidates.filter(
          (row) =>
            !withdrawn.has(row.noteId as string) ||
            deviceOfSession(row.id) ||
            isReceivedSession(row.id) ||
            isDeleted(
              this.globalId(row.id),
              row.noteId as string,
              row.dateModified as number
            )
        );
        for (const rows of chunks(doomed, 100)) {
          if (this.stopped) throw this.cancelled;
          await tx.noteHistory.sessionContent.collection.delete(
            rows.map((row) => row.sessionContentId as string)
          );
          await tx.noteHistory.collection.delete(rows.map((row) => row.id));
        }
        // an edit of the same five minutes that nobody has deleted
        for (const { id } of doomed)
          if (isReceivedSession(id) && !isSetAside(id)) await takeBack(tx, id);
        if (this.stopped) throw this.cancelled;
        return doomed.length;
      });
    }
    return count;
  }

  private async push(state: State, account: string, key: PackKey) {
    const rows = await this.db
      .sql()
      .selectFrom("notehistory")
      .select(["id", "noteId", "dateModified"])
      .execute();
    const revisions = await this.revisions(rows.map((row) => row.id));
    // the vault's promise holds in the packs too, whoever locked the note
    const locked = await this.allLockedNotes();
    const lockedVersions = await this.lockedVersions([...locked]);
    const parents = await this.db
      .sql()
      .selectFrom("notes")
      .where((eb) =>
        eb.or([eb("localOnly", "==", true), eb("deleted", "==", true)])
      )
      .select(["id", "localOnly"])
      .execute();
    const excluded = new Set([
      ...parents.map((parent) => parent.id),
      ...Object.values(state.peerWithdrawals || {}).flat()
    ]);
    const known = new Set([
      ...(state.withdrawn || []),
      ...rows.filter((row) => deviceOfSession(row.id)).map((row) => row.noteId),
      ...state.packs.flatMap((pack) => pack.ids.map(noteOf)),
      ...Object.keys(state.published).map(noteOf)
    ]);
    // one deleted for good stays withdrawn: the others may not have heard yet
    const withdrawn = parents
      .filter((parent) =>
        parent.localOnly
          ? known.has(parent.id)
          : state.withdrawn?.includes(parent.id)
      )
      .map((parent) => parent.id)
      .sort();
    // with another date it is another text: one that is no version here, or it
    // would have replaced this one
    const elsewhere = Object.entries(state.held || {});
    const isElsewhere = (id: string, dateModified: number) =>
      elsewhere.some(([path, pack]) => {
        if (!(id in pack)) return false;
        // of two that have both published it, the first by ID goes on
        if (id in state.published && path.split("/")[0] > this.device.id)
          return false;
        const held = pack[id];
        const [date, revision] =
          typeof held === "number" ? [dateModified, held] : held;
        return (
          date === dateModified && revision >= (revisions[id]?.revision || 0)
        );
      });
    const current = new Map(
      rows
        .filter(
          (row) =>
            !isSetAside(row.id) &&
            !excluded.has(row.noteId as string) &&
            (!deviceOfSession(row.id) || revisions[row.id]?.local) &&
            (lockedVersions.has(row.id) || !locked.has(row.noteId as string)) &&
            !isElsewhere(row.id, row.dateModified as number)
        )
        .map((row) => [row.id, row.dateModified as number])
    );
    const publishedTwice = new Set(
      rows
        .filter(
          (row) =>
            row.id in state.published &&
            isElsewhere(row.id, row.dateModified as number)
        )
        .map((row) => row.id)
    );
    const publishedRevisions = (state.publishedRevisions ??= {});
    const fresh = [...current].filter(
      ([id, dateModified]) =>
        // its title may be still to come: it is for the next run then
        !(isReceivedSession(id) && isBeingReceived(this.db, noteOf(id))) &&
        (state.published[id] !== dateModified ||
          (publishedRevisions[id] || 0) !== (revisions[id]?.revision || 0))
    );
    const isDeleted = deletions(state.markers);

    // Packs to write again: with little left in them, with something since
    // deleted, made with an old key, or small enough to be joined by what is new.
    const freshIds = new Set(fresh.map(([id]) => id));
    const isLive = (id: string) => current.has(id) && !freshIds.has(id);
    const isGone = (id: string) =>
      isDeleted(this.globalId(id), noteOf(id), state.published[id] || 0);
    const again = state.packs.filter((pack) => {
      if (!pack.ids.length) return false;
      const live = pack.ids.filter(isLive).length;
      return (
        (pack.keyId && pack.keyId !== key.id) ||
        pack.ids.some(
          (id) =>
            excluded.has(noteOf(id)) ||
            isGone(id) ||
            freshIds.has(id) ||
            publishedTwice.has(id) ||
            (locked.has(noteOf(id)) && !current.has(id))
        ) ||
        live < pack.ids.length / 2 ||
        (fresh.length > 0 && live < MAX_PACK_VERSIONS / 2)
      );
    });
    const access = this.shared?.all() || [];
    const markers =
      signature(state.markers, access) + "/" + withdrawn.join(",");
    const markerPacks = state.packs.filter((pack) => pack.hasMarkers);
    const markersChanged =
      (state.markers.length > 0 ||
        access.length > 0 ||
        withdrawn.length > 0 ||
        !!state.withdrawn?.length) &&
      (markers !== state.publishedMarkers ||
        markerPacks.some((pack) => pack.keyId && pack.keyId !== key.id));
    if (!fresh.length && !again.length && !markersChanged) return 0;

    const written: State["packs"] = [];
    const write = async (
      versions: PackedVersion[],
      markers: Marker[],
      access?: unknown[]
    ) => {
      const { bytes, name } = await sealPack(
        {
          v: 1,
          device: this.device,
          versions,
          markers,
          access,
          withdrawn:
            !versions.length && withdrawn.length ? withdrawn : undefined
        },
        key,
        account
      );
      if (
        versions.length &&
        (
          await excludedNotes(
            this.db,
            versions.map((v) => v.noteId)
          )
        ).size
      )
        throw new Error(
          "A note's sync setting changed. Retrying on the next sync."
        );
      await this.check();
      await this.transport.write(account, name, bytes);
      await this.check();
      written.push({
        name,
        keyId: key.id,
        ids: versions.map((v) => this.rowId(v.id)),
        ...(versions.length ? {} : { hasMarkers: true as const })
      });
    };

    let versions: PackedVersion[] = [];
    let size = 0;
    const ids = new Set([
      ...again.flatMap((pack) => pack.ids).filter(isLive),
      ...freshIds
    ]);
    for (const batch of chunks([...ids], 100))
      for (const version of await this.readVersions(batch, revisions)) {
        versions.push(version);
        size += JSON.stringify([version.data, version.saves]).length;
        if (versions.length >= MAX_PACK_VERSIONS || size >= MAX_PACK_BYTES) {
          await write(versions, []);
          versions = [];
          size = 0;
        }
      }
    if (versions.length) await write(versions, []);
    // markers are few and small: always all of them, in a pack of their own
    if (markersChanged) await write([], state.markers, access);

    // the new packs are written before the ones they replace go
    const replaced = new Set(again.map((pack) => pack.name));
    if (markersChanged)
      for (const pack of markerPacks)
        if (!pack.ids.length) replaced.add(pack.name);
    state.packs = [
      ...state.packs.filter((pack) => !replaced.has(pack.name)),
      ...written
    ];
    state.publishedMarkers = markers;
    state.withdrawn = withdrawn;
    for (const id of Object.keys(state.published))
      if (!current.has(id)) {
        delete state.published[id];
        delete publishedRevisions[id];
      }
    for (const [id, dateModified] of fresh) {
      state.published[id] = dateModified;
      publishedRevisions[id] = revisions[id]?.revision || 0;
    }
    await this.save(state);
    for (const name of replaced) {
      await this.check();
      await this.transport.remove(account, name);
    }
    return fresh.length;
  }

  private async allLockedNotes() {
    const rows = await this.db
      .sql()
      .selectFrom("content")
      .where("locked", "==", true)
      .select("noteId")
      .execute();
    return new Set(rows.map((row) => row.noteId as string));
  }

  /**
   * The versions of these notes that are locked themselves. The text tells: one
   * for a new title only used to be marked wrong. Only asked for these notes, as
   * the database reads through all of a text to get to what is stored after it.
   */
  private async lockedVersions(noteIds: string[]) {
    const versions = new Set<string>();
    for (const ids of chunks(noteIds, 500)) {
      const rows = await this.db
        .sql()
        .selectFrom("notehistory as v")
        .innerJoin("sessioncontent as c", "c.id", "v.sessionContentId")
        .where("v.noteId", "in", ids)
        .where("c.locked", "==", true)
        .select("v.id")
        .execute();
      for (const { id } of rows) versions.add(id);
    }
    return versions;
  }

  /** The revisions of the versions there are. Those of others are let go of. */
  private async revisions(ids: string[]) {
    const revisions = (await this.db.kv().read("daHistoryRevisions")) || {};
    const there = new Set(ids);
    const gone = Object.keys(revisions).filter((id) => !there.has(id));
    if (!gone.length) return revisions;
    await this.db.transaction(async (tx) => {
      const latest = (await tx.kv().read("daHistoryRevisions")) || {};
      for (const id of gone) {
        delete latest[id];
        delete revisions[id];
      }
      await tx.kv().write("daHistoryRevisions", latest);
    });
    return revisions;
  }

  private async readVersions(
    ids: string[],
    revisions: Record<string, { revision: number }>
  ): Promise<PackedVersion[]> {
    const sessions = await this.db.noteHistory.collection.records(ids);
    const contents =
      await this.db.noteHistory.sessionContent.collection.records(
        ids.map(makeSessionContentId)
      );
    const saves = await savesOf(this.db, ids);
    const versions: PackedVersion[] = [];
    for (const id of ids) {
      const session = sessions[id] as HistorySession | undefined;
      const content = contents[makeSessionContentId(id)] as
        | SessionContentItem
        | undefined;
      if (!session || !content) continue;
      versions.push({
        id: this.globalId(id),
        revision: revisions[id]?.revision,
        noteId: session.noteId,
        dateCreated: session.dateCreated,
        dateModified: session.dateModified,
        locked: !!content.locked || isCipher(content.data),
        title: content.title || "",
        type: content.contentType,
        // stored by a Notesnook from before October 2023
        data:
          content.compressed && typeof content.data === "string"
            ? await (await this.db.compressor()).decompress(content.data)
            : content.data,
        saves: saves[id]
      });
    }
    return versions;
  }
}

/** Notes with no part in history sync: local-only ones, and deleted ones. */
async function excludedNotes(db: Database, ids: string[]) {
  const excluded = new Set<string>();
  for (const batch of chunks([...new Set(ids)], 100)) {
    const notes = await db
      .sql()
      .selectFrom("notes")
      .where("id", "in", batch)
      .where((eb) =>
        eb.or([eb("localOnly", "==", true), eb("deleted", "==", true)])
      )
      .select("id")
      .execute();
    for (const note of notes) excluded.add(note.id);
  }
  return excluded;
}

async function lockedNotes(db: Database, ids: string[]) {
  const locked = new Set<string>();
  for (const batch of chunks([...new Set(ids)], 100)) {
    const rows = await db
      .sql()
      .selectFrom("content")
      .where("noteId", "in", batch)
      .where("locked", "==", true)
      .select("noteId")
      .execute();
    for (const row of rows) locked.add(row.noteId as string);
  }
  return locked;
}

/** A version, and for a received one what is set aside for it. */
const isVersion = (
  eb: ExpressionBuilder<DatabaseSchema, "notehistory">,
  id: string,
  { until, dates }: Marker
) => {
  const [after, before] = setAsideFor(id);
  return eb.and([
    isReceivedSession(id)
      ? eb.or([
          eb("id", "==", id),
          eb.and([eb("id", ">", after), eb("id", "<", before)])
        ])
      : eb("id", "==", id),
    ...(until ? [eb("dateModified", "<=", until)] : []),
    ...(dates ? [eb("dateModified", "in", dates)] : [])
  ]);
};

const withoutDevice = (id: string) => id.replace(/_from-[a-z0-9]+-/, "_");

/** Changes whenever a marker is added or moved on. */
const signature = (markers: Marker[], access: { clock: number }[]) =>
  [
    markers.length,
    markers.reduce(
      (sum, { at, until = 0, dates = [] }) =>
        [at, until, ...dates].reduce((a, b) => (a + b) % 1e15, sum),
      0
    ),
    access.length,
    access.reduce((sum, record) => sum + record.clock, 0)
  ].join("/");

function deletions(markers: Marker[]) {
  const versions = new Map<string, Marker>();
  const notes = new Map<string, number>();
  for (const marker of markers) {
    const { noteId, version, at } = marker;
    if (version) versions.set(version, marker);
    if (noteId) notes.set(noteId, Math.max(at, notes.get(noteId) || 0));
  }
  return (id: string, noteId: string, dateModified: number) => {
    if ((notes.get(noteId) || 0) >= dateModified) return true;
    const marker = versions.get(id);
    if (!marker) return false;
    const { until, dates } = marker;
    if (dates) return dates.includes(dateModified);
    return !until || dateModified <= until;
  };
}

/** Adds what is new: for a note, only its latest marker matters. */
function addMarkers(to: Marker[], from: Marker[]) {
  for (const marker of from) {
    if (typeof marker?.at !== "number") continue;
    const known = to.find((m) =>
      marker.version ? m.version === marker.version : m.noteId === marker.noteId
    );
    if (!known) {
      to.push({ ...marker });
      continue;
    }
    known.at = Math.max(known.at, marker.at);
    // one that has none of these is for all states
    if (known.until && marker.until)
      known.until = Math.max(known.until, marker.until);
    else delete known.until;
    if (known.dates && marker.dates)
      known.dates = [...new Set([...known.dates, ...marker.dates])];
    else delete known.dates;
  }
}

function isValid(version: PackedVersion, device: string) {
  const from = deviceOfSession(version.id);
  return (
    typeof version.id === "string" &&
    typeof version.noteId === "string" &&
    version.id.startsWith(`${version.noteId}_`) &&
    (!version.revision ||
      (Number.isSafeInteger(version.revision) &&
        version.revision > 0 &&
        version.locked &&
        isCipher(version.data as any))) &&
    (from
      ? from === device || !!version.revision
      : isReceivedSession(version.id) && !isSetAside(version.id)) &&
    typeof version.dateModified === "number" &&
    typeof version.dateCreated === "number" &&
    (typeof version.data === "string" ||
      isCipher(version.data as any) ||
      // of a note that has only a title
      (from !== undefined && !version.locked && version.data === null))
  );
}

function* chunks<T>(items: T[], size: number) {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}
