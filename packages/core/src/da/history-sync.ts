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
import type Database from "../api/index.js";
import { logger } from "../logger.js";
import { ContentType, HistorySession, SessionContentItem } from "../types.js";
import { isCipher } from "../utils/crypto.js";
import { makeSessionContentId } from "../utils/id.js";
import { HISTORY_DELETED } from "./history-events.js";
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
import { isReceivedSession } from "./received-history.js";

const FROM = "_from-";
const MAX_PACK_VERSIONS = 200;
const MAX_PACK_BYTES = 2 * 1024 * 1024;

/**
 * What carries packs between the user's computers: a folder some tool keeps the
 * same on all of them, or a connection. Each computer writes only to a place of
 * its own, so nothing here can conflict.
 */
export interface HistoryTransport {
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
  merge(records: unknown[]): void;
};

export type HistorySyncResult = {
  /** Versions that came from other computers in this run. */
  received: number;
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
  /** This computer's versions in its packs: row ID to dateModified. */
  published: Record<string, number>;
  packs: { name: string; keyId: string; ids: string[]; hasMarkers?: true }[];
  /** Which markers this computer's marker pack has. */
  publishedMarkers?: string;
  /** Other computers' packs already taken in. */
  read: Record<string, true>;
  markers: Marker[];
  names: Record<string, string>;
};

/** The computer a version was made on, if it came from another of the user's. */
export function deviceOfSession(sessionId: string) {
  const i = sessionId.indexOf(FROM);
  return i < 0 ? undefined : sessionId.slice(i + FROM.length).split("-")[0];
}

/**
 * Version history kept the same on the user's computers. Each writes its
 * versions, and what it deleted, into packs of its own, and takes in the
 * others'. There is nothing to merge: a version is only ever written by the
 * computer that made it (a received one, by any, but always the same), and a
 * deletion marker always wins. Nothing missing or unreadable is ever taken as
 * deleted.
 *
 * Every row stays localOnly: none of this goes through Notesnook's server.
 */
export class HistorySync {
  private readonly logger = logger.scope("HistorySync");
  private readonly mutex = new Mutex();
  private readonly subscription;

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
    this.subscription = db.eventManager.subscribe(
      HISTORY_DELETED,
      (deleted: { noteIds?: string[]; sessionId?: string }) =>
        this.onDeleted(deleted)
    );
  }

  stop() {
    this.subscription.unsubscribe();
  }

  /** Takes in what is new from the other computers, then writes what is new here. */
  run(): Promise<HistorySyncResult | undefined> {
    return this.mutex.runExclusive(async () => {
      const user = await this.db.user.getUser();
      const accountKeys = user && (await this.db.user.getDataEncryptionKeys());
      if (!user || !accountKeys?.length) return;

      const account = await accountFolder(user.id);
      const newest = accountKeys.reduce((a, b) =>
        b.version > a.version ? b : a
      );
      const key = await derivePackKey(newest.key);
      const keys = await Promise.all(
        accountKeys.map((k) => (k === newest ? key : derivePackKey(k.key)))
      );

      const state = await this.load();
      const pulled = await this.pull(state, account, keys);
      await this.applyMarkers(state.markers);
      if (pulled.received) await this.db.noteHistory.cleanup();
      const sent = await this.push(state, account, key);
      return {
        ...pulled,
        sent,
        devices: Object.entries(state.names).map(([id, name]) => ({ id, name }))
      };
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
    if (state?.device === this.device.id) return state;
    return {
      device: this.device.id,
      published: {},
      packs: [],
      read: {},
      markers: state?.markers || [],
      names: state?.names || {}
    };
  }

  private save(state: State) {
    return this.db.kv().write("daHistorySync", state);
  }

  private onDeleted(deleted: { noteIds?: string[]; sessionId?: string }) {
    const at = Date.now();
    return this.mutex
      .runExclusive(async () => {
        const state = await this.load();
        const markers: Marker[] = (deleted.noteIds || []).map((noteId) => ({
          noteId,
          at
        }));
        if (deleted.sessionId)
          markers.push({ version: this.globalId(deleted.sessionId), at });
        addMarkers(state.markers, markers);
        await this.save(state);
      })
      .catch((e) => this.logger.error(e, "Couldn't note a deletion"));
  }

  /**
   * A version's ID on every computer but the one that made it. There, it is
   * upstream's <note>_<time>, which two computers could both have.
   */
  private globalId(rowId: string) {
    if (isReceivedSession(rowId) || deviceOfSession(rowId)) return rowId;
    const i = rowId.lastIndexOf("_");
    return `${rowId.slice(0, i)}${FROM}${this.device.id}-${rowId.slice(i + 1)}`;
  }

  private rowId(globalId: string) {
    return globalId.replace(`${FROM}${this.device.id}-`, "_");
  }

  private async pull(state: State, account: string, keys: PackKey[]) {
    const result = { received: 0, waiting: 0, unreadable: 0 };
    const listed = await this.transport.list(account);
    const own = new Set(state.packs.map((pack) => pack.name));

    for (const { device, name } of listed) {
      const path = `${device}/${name}`;
      const isOwn = device === this.device.id;
      if (state.read[path] || (isOwn && own.has(name))) continue;
      try {
        const bytes = await this.transport.read(account, device, name);
        const pack = await openPack(bytes, name, device, account, keys);
        const versions = pack.versions.filter((v) => isValid(v, device));
        addMarkers(state.markers, pack.markers);
        if (!isOwn && pack.access) this.shared?.merge(pack.access);
        result.received += await this.takeIn(versions, state, isOwn);
        if (isOwn)
          // written by this computer before it signed out, or just before it
          // stopped: it goes on from there
          state.packs.push({
            name,
            keyId: "",
            ids: versions.map((v) => this.rowId(v.id)),
            ...(pack.markers.length || pack.access?.length
              ? { hasMarkers: true as const }
              : {})
          });
        else {
          state.read[path] = true;
          state.names[device] = pack.device.name;
        }
      } catch (e) {
        if (e instanceof UnknownKeyError) result.unreadable++;
        else {
          result.waiting++;
          if (!(e instanceof IncompletePackError))
            this.logger.error(e, "Couldn't read a pack", { path });
        }
      }
    }

    // forget packs their computers have since replaced
    const present = new Set(listed.map((p) => `${p.device}/${p.name}`));
    for (const path of Object.keys(state.read))
      if (!present.has(path)) delete state.read[path];
    await this.save(state);
    return result;
  }

  private async takeIn(
    versions: PackedVersion[],
    state: State,
    isOwn: boolean
  ) {
    const isDeleted = deletions(state.markers);
    let taken = 0;
    for (const batch of chunks(versions, 100)) {
      const ids = batch.map((v) => this.rowId(v.id));
      // the same version may be here as if made here: in a home folder copied
      // from its computer, or a backup of it restored
      const here = await this.db.noteHistory.collection.records([
        ...ids,
        ...ids.map(withoutDevice)
      ]);
      const locked = await this.lockedNotes(batch.map((v) => v.noteId));
      const sessions: HistorySession[] = [];
      const contents: SessionContentItem[] = [];
      for (const version of batch) {
        const id = this.rowId(version.id);
        if (isReceivedSession(id) || isOwn)
          // it needn't be written by this computer too
          state.published[id] = version.dateModified;
        if (isDeleted(version.id, version.noteId, version.dateModified))
          continue;
        // a note locked here keeps no readable version, wherever it was made
        if (locked.has(version.noteId) && !version.locked) continue;
        const existing = here[id];
        if (existing && existing.dateModified >= version.dateModified) continue;
        const twin = here[withoutDevice(id)];
        if (twin && twin.dateModified === version.dateModified) continue;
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
      await this.db.noteHistory.sessionContent.collection.put(contents);
      await this.db.noteHistory.collection.put(sessions);
      taken += sessions.length;
    }
    return taken;
  }

  private async lockedNotes(noteIds: string[]) {
    const rows = await this.db
      .sql()
      .selectFrom("content")
      .where("noteId", "in", [...new Set(noteIds)])
      .where("locked", "==", true)
      .select("noteId")
      .execute();
    return new Set(rows.map((row) => row.noteId));
  }

  /** Deletes here what a marker, from any computer, says is deleted. */
  private async applyMarkers(markers: Marker[]) {
    for (const batch of chunks(markers, 50)) {
      const doomed = await this.db
        .sql()
        .selectFrom("notehistory")
        .where((eb) =>
          eb.or(
            batch.map((m) =>
              m.version
                ? eb("id", "==", this.rowId(m.version))
                : eb.and([
                    eb("noteId", "==", m.noteId || ""),
                    eb("dateModified", "<=", m.at)
                  ])
            )
          )
        )
        .select(["id", "sessionContentId"])
        .execute();
      if (!doomed.length) continue;
      await this.db.noteHistory.sessionContent.collection.delete(
        doomed.map((row) => row.sessionContentId as string)
      );
      await this.db.noteHistory.collection.delete(doomed.map((row) => row.id));
    }
  }

  private async push(state: State, account: string, key: PackKey) {
    const rows = await this.db
      .sql()
      .selectFrom("notehistory")
      .select(["id", "dateModified"])
      .execute();
    const current = new Map(
      rows
        .filter((row) => !deviceOfSession(row.id))
        .map((row) => [row.id, row.dateModified as number])
    );
    const fresh = [...current].filter(
      ([id, dateModified]) => state.published[id] !== dateModified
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
        pack.ids.some(isGone) ||
        live < pack.ids.length / 2 ||
        (fresh.length > 0 && live < MAX_PACK_VERSIONS / 2)
      );
    });
    const access = this.shared?.all() || [];
    const markers = signature(state.markers, access);
    const markerPacks = state.packs.filter((pack) => pack.hasMarkers);
    const markersChanged =
      (state.markers.length > 0 || access.length > 0) &&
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
        { v: 1, device: this.device, versions, markers, access },
        key,
        account
      );
      await this.transport.write(account, name, bytes);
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
      for (const version of await this.readVersions(batch)) {
        versions.push(version);
        size += JSON.stringify(version.data).length;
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
    for (const id of Object.keys(state.published))
      if (!current.has(id)) delete state.published[id];
    for (const [id, dateModified] of fresh) state.published[id] = dateModified;
    await this.save(state);
    for (const name of replaced)
      await this.transport
        .remove(account, name)
        .catch((e) => this.logger.error(e, "Couldn't remove an old pack"));
    return fresh.length;
  }

  private async readVersions(ids: string[]): Promise<PackedVersion[]> {
    const sessions = await this.db.noteHistory.collection.records(ids);
    const contents =
      await this.db.noteHistory.sessionContent.collection.records(
        ids.map(makeSessionContentId)
      );
    const versions: PackedVersion[] = [];
    for (const id of ids) {
      const session = sessions[id] as HistorySession | undefined;
      const content = contents[makeSessionContentId(id)] as
        | SessionContentItem
        | undefined;
      if (!session || !content) continue;
      versions.push({
        id: this.globalId(id),
        noteId: session.noteId,
        dateCreated: session.dateCreated,
        dateModified: session.dateModified,
        locked: !!content.locked || isCipher(content.data),
        title: content.title || "",
        type: content.contentType,
        data: content.data
      });
    }
    return versions;
  }
}

const noteOf = (rowId: string) => rowId.split("_")[0];

const withoutDevice = (id: string) => id.replace(/_from-[a-z0-9]+-/, "_");

/** Changes whenever a marker is added or moved on. */
const signature = (markers: Marker[], access: { clock: number }[]) =>
  [
    markers.length,
    markers.reduce((sum, m) => sum + m.at, 0),
    access.length,
    access.reduce((sum, record) => sum + record.clock, 0)
  ].join("/");

function deletions(markers: Marker[]) {
  const versions = new Set<string>();
  const notes = new Map<string, number>();
  for (const { noteId, version, at } of markers) {
    if (version) versions.add(version);
    if (noteId) notes.set(noteId, Math.max(at, notes.get(noteId) || 0));
  }
  return (id: string, noteId: string, dateModified: number) =>
    versions.has(id) || (notes.get(noteId) || 0) >= dateModified;
}

/** Adds what is new: for a note, only its latest marker matters. */
function addMarkers(to: Marker[], from: Marker[]) {
  for (const marker of from) {
    if (typeof marker?.at !== "number") continue;
    const known = to.find((m) =>
      marker.version ? m.version === marker.version : m.noteId === marker.noteId
    );
    if (!known) to.push(marker);
    else if (marker.at > known.at) known.at = marker.at;
  }
}

function isValid(version: PackedVersion, device: string) {
  const from = deviceOfSession(version.id);
  return (
    typeof version.id === "string" &&
    typeof version.noteId === "string" &&
    version.id.startsWith(`${version.noteId}_`) &&
    (from ? from === device : isReceivedSession(version.id)) &&
    typeof version.dateModified === "number" &&
    typeof version.dateCreated === "number" &&
    (typeof version.data === "string" || isCipher(version.data as any))
  );
}

function* chunks<T>(items: T[], size: number) {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}
