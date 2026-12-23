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

import { Cipher } from "@notesnook/crypto";
import { Mutex } from "async-mutex";
import Database from "./index.js";
import { EVENTS } from "../common.js";
import { isCipher } from "../utils/crypto.js";
import { Note, NoteContent } from "../types.js";
import { logger } from "../logger.js";
import { changeVaultPassword } from "../da/vault-password.js";
import { saveKeptEdit } from "../da/kept-edits.js";

export const VAULT_ERRORS = {
  noVault: "ERR_NO_VAULT",
  vaultLocked: "ERR_VAULT_LOCKED",
  wrongPassword: "ERR_WRONG_PASSWORD",
  /** DA fork: the note's text needs one that the vault doesn't have here yet. */
  otherPassword: "ERR_OTHER_PASSWORD"
};

/** DA fork */
export type KeptEdit = {
  id: string;
  content: NoteContent<false>;
  sessionId?: string;
  date: number;
  /** The note's text that this is, encrypted with an earlier password. */
  replaces?: string;
};

/** DA fork: a locked text seen to open, and the editor's session that wrote it. */
type OpenedText = { cipher: string; sessionId?: string };

/** DA fork: the vault got another key while something was being encrypted. */
class KeyChangedError extends Error {}
/** DA fork: what would be overwritten hasn't been seen to open with its key. */
class UnknownTextError extends Error {
  constructor(readonly data: Cipher<"base64">) {
    super();
  }
}

export default class Vault {
  private vaultPassword?: string;
  private erasureTimeout = 0;
  private key = "svvaads1212#2123";
  /** DA fork: a note isn't saved while the password changes. */
  private readonly saving = new Mutex();
  /** DA fork: the vault's key when the password was last seen to open it. */
  private openedKey?: string;
  /**
   * DA fork: edits that couldn't be saved as the vault was locked, by note. The
   * password having been changed on another device locks it in the middle of
   * one. They are saved once it is open, and only ever kept in memory. There is
   * one for each session of the editor: a later one can be of another text.
   */
  private readonly kept = new Map<string, KeptEdit[]>();
  /** DA fork: the locked text last seen to open with the vault's password. */
  private readonly opened = new Map<string, OpenedText>();
  /** DA fork: texts being kept as the password was changed (`keepTexts`). */
  private keeping: Promise<void> = Promise.resolve();

  private get password() {
    return this.vaultPassword;
  }

  private set password(value) {
    if (this.vaultPassword !== value) {
      this.vaultPassword = value;
      if (value) this.db.eventManager.publish(EVENTS.vaultUnlocked);
    }

    if (value) {
      this.startEraser();
    }
  }

  private startEraser() {
    clearTimeout(this.erasureTimeout);

    const lockAfter = this.db.settings.getVaultLockAfter();
    if (lockAfter < 0) return;

    this.erasureTimeout = setTimeout(() => {
      this.lock();
      this.db.eventManager.publish(EVENTS.vaultAutoLocked);
    }, lockAfter) as unknown as number;
  }

  constructor(private readonly db: Database) {
    this.password = undefined;
    db.eventManager.subscribe(EVENTS.userLoggedOut, () => {
      this.password = undefined;
      this.kept.clear();
      this.opened.clear();
    });
  }

  get unlocked() {
    return !!this.vaultPassword;
  }

  /**
   * DA fork: sync has brought another state of the vault. If its password was
   * changed, the vault locks here at once, not only at the next save.
   */
  async vaultMerged() {
    const hasKey = await this.exists();
    if (this.unlocked)
      if (hasKey) await this.getOpenedKey().catch(() => undefined);
      else await this.lock();
    // removed on another device, and its notes are open to all: no password
    // will ever be asked for again
    if (!hasKey) await this.saveKept();
  }

  /** DA fork: for notes that sync or the trash brought back. */
  async resumeEdits(ids: string[]) {
    if (!this.kept.size || !(this.unlocked || !(await this.exists()))) return;
    await this.saveKept(ids.filter((id) => this.kept.has(id)));
  }

  async create(password: string) {
    const vaultKey = await this.getKey();
    if (!vaultKey || !isCipher(vaultKey)) {
      const encryptedData = await this.db
        .storage()
        .encrypt({ password }, this.key);
      await this.setKey(encryptedData);
      this.password = password;
      this.openedKey = encryptedData.cipher;
    }
    return true;
  }

  async lock() {
    this.password = undefined;
    this.db.eventManager.publish(EVENTS.vaultLocked);
    return true;
  }

  async unlock(password: string) {
    await this.checkPassword(password);
    await this.keeping;
    await this.saveKept();
    return true;
  }

  private async checkPassword(password: string) {
    const vaultKey = await this.getKey();
    if (!vaultKey || !(await this.exists(vaultKey)))
      throw new Error(VAULT_ERRORS.noVault);
    try {
      await this.db.storage().decrypt({ password }, vaultKey);
    } catch (e) {
      throw new Error(VAULT_ERRORS.wrongPassword);
    }
    this.password = password;
    this.openedKey = vaultKey.cipher;
  }

  /** DA fork: whether what was typed last waits for the vault to be unlocked. */
  hasKeptEdit(noteId?: string) {
    return noteId === undefined ? this.kept.size > 0 : this.kept.has(noteId);
  }

  private keep(edit: KeptEdit) {
    const others = (this.kept.get(edit.id) || []).filter(
      (other) => other.sessionId !== edit.sessionId || other.date > edit.date
    );
    if (others.some((other) => other.sessionId === edit.sessionId)) return;
    this.kept.set(
      edit.id,
      [...others, edit].sort((a, b) => a.date - b.date)
    );
  }

  /**
   * DA fork: the password was changed on another device. That one encrypted
   * again the notes it had, but not what was saved here just before the change
   * was heard of. Such a text would need the old password from now on: it is
   * kept, to be saved with the new one as soon as the vault is unlocked.
   */
  private async keepTexts(password: string) {
    for (const [id, { cipher, sessionId }] of [...this.opened])
      try {
        const current = await this.db.content.findByNoteId(id);
        if (!current?.locked || current.data.cipher !== cipher) continue;
        const { type, data } = await this.decryptContent(current, password);
        const date = current.dateEdited;
        const content = { type, data };
        this.keep({ id, sessionId, content, date, replaces: cipher });
      } catch (e) {
        logger.error(e, "Couldn't keep a text for the vault's new password");
      }
  }

  /** `editedAt`: when a note was last edited, if it has been written since. */
  private async saveKept(noteIds = [...this.kept.keys()], editedAt?: number) {
    for (const id of noteIds) {
      const latest = editedAt ?? (await this.lastEdited(id));
      // Trash is reversible. Keep these drafts until restore or permanent deletion.
      if (await this.db.notes.trashed(id)) continue;
      const edits = this.kept.get(id) || [];
      this.kept.delete(id);
      for (const edit of edits) {
        try {
          await saveKeptEdit(this.db, edit, edit.date >= latest);
        } catch (e) {
          logger.error(e, "Couldn't save an edit from before the vault locked");
          this.keep(edit);
        }
      }
    }
  }

  private async lastEdited(noteId: string) {
    return (await this.db.content.findByNoteId(noteId))?.dateEdited || 0;
  }

  async changePassword(oldPassword: string, newPassword: string) {
    const vault = await this.db.vaults.default();
    if (!vault) throw new Error(VAULT_ERRORS.noVault);

    if (await this.unlock(oldPassword))
      await changeVaultPassword(
        this.db,
        vault.id,
        this.key,
        oldPassword,
        newPassword,
        (key, transaction) =>
          this.saving.runExclusive(async () => {
            if (!(await transaction())) return false;
            // what is saved from now on is saved with the new one
            this.openedKey = key.cipher;
            if (this.password) this.password = newPassword;
            return true;
          })
      );
  }

  async clear(password: string) {
    const vault = await this.db.vaults.default();
    if (!vault) return;

    if (await this.unlock(password)) {
      const relations = await this.db.relations.from(vault, "note").get();
      for (const { toId: noteId } of relations) {
        await this.unlockNote(noteId, password, true);
      }
    }
  }

  /**
   *
   * There's an unintentional and unrelated bug where multiple vaults
   * can be created.
   * So when user triggers delete, we should delete all vaults.
   */
  async delete(deleteAllLockedNotes = false) {
    const vaults = await this.db.vaults.all.items();
    if (!vaults.length) return;

    if (deleteAllLockedNotes) {
      const lockedIds = new Set<string>();
      for (const vault of vaults) {
        const relations = await this.db.relations.from(vault, "note").get();
        for (const { toId } of relations) {
          lockedIds.add(toId);
        }
      }
      if (lockedIds.size) {
        await this.db.notes.remove(...lockedIds);
      }
    }

    await this.db.vaults.removeAll();
    this.password = undefined;
    this.kept.clear();
  }

  /**
   * Locks (add to vault) a note
   */
  async add(noteId: string) {
    await this.lockNote({ id: noteId });
  }

  /**
   * Permanently unlocks (remove from vault) a note
   */
  async remove(noteId: string, password: string) {
    const editedAt = await this.lastEdited(noteId);
    await this.unlockNote(noteId, password, true);
    // DA fork: what was typed before the vault locked goes along
    await this.saveKept([noteId], editedAt);
  }

  /**
   * Temporarily unlock (open) a note
   */
  async open(
    noteId: string,
    password?: string
  ): Promise<(Note & { content?: NoteContent<false> }) | undefined> {
    const note = await this.db.notes.note(noteId);
    if (!note) return;

    // DA fork: what was typed before the vault locked comes first
    if (password && this.kept.size)
      await this.unlock(password).catch(() => false);

    const stored = await this.db.content.findByNoteId(noteId);
    let content: NoteContent<false> | undefined;
    try {
      content = await this.unlockNote(noteId, password || this.password, false);
    } catch (e) {
      // DA fork: the vault's password is right, but not that of this text
      if (password && (await this.unlock(password).catch(() => false)))
        throw new Error(VAULT_ERRORS.otherPassword);
      throw e;
    }

    if (password) {
      try {
        await this.unlock(password);
      } catch {
        // DA fork: and here it is the other way round
        if (content && stored?.locked) {
          await this.renew(noteId, content, stored.data.cipher);
          content = await this.latest(noteId, content, stored.data.cipher);
        }
      }
    }

    return { ...note, content };
  }

  /**
   * DA fork: a note that opened with a password the vault had before gets the
   * one it has now: at once, or when the vault is unlocked.
   */
  private async renew(
    id: string,
    content: NoteContent<false>,
    replaces: string
  ) {
    const current = await this.db.content.findByNoteId(id);
    if (!current?.locked || current.data.cipher !== replaces) return;
    if (!(await this.exists())) return;
    const date = current.dateEdited;
    this.keep({ id, content, date, replaces });
    this.opened.set(id, { cipher: replaces });
    if (this.unlocked) await this.saveKept([id]);
  }

  /**
   * DA fork: what a note says now that `renew` is done. An edit that waited may
   * have been saved over the text it was opened with, or be waiting still.
   */
  private async latest(
    id: string,
    opened: NoteContent<false>,
    cipher: string
  ): Promise<NoteContent<false>> {
    const current = await this.db.content.findByNoteId(id);
    const [waiting] = (this.kept.get(id) || []).slice(-1);
    if (waiting && waiting.date >= (current?.dateEdited || 0))
      return waiting.content;
    if (!current?.locked || current.data.cipher === cipher) return opened;
    const { type, data } = await this.decryptContent(current);
    return { type, data };
  }

  /**
   * Saves a note in the vault
   */
  async save(note: {
    content?: NoteContent<false>;
    sessionId?: string;
    id: string;
  }) {
    if (!note) return;
    const { id, sessionId, content } = note;
    try {
      return await this.saveOrFail(note);
    } catch (e) {
      // (a note can arrive locked before the vault it is in does)
      const { vaultLocked, otherPassword, noVault } = VAULT_ERRORS;
      if (
        content &&
        [vaultLocked, otherPassword, noVault].includes((e as Error).message)
      )
        this.keep({ id, sessionId, content, date: Date.now() });
      throw e;
    }
  }

  /** DA fork: the same, but what can't be saved now isn't saved later either. */
  async saveOrFail(note: Parameters<Vault["save"]>[0]) {
    // roll over erase timer
    this.startEraser();
    return await this.lockNote(note);
  }

  async exists(vaultKey?: Cipher<"base64">) {
    if (!vaultKey) vaultKey = await this.getKey();
    return !!vaultKey && isCipher(vaultKey);
  }

  // Private & internal methods

  private async getVaultPassword(): Promise<string> {
    return (await this.getOpenedKey()).password;
  }

  /** DA fork: the password, and the vault's key that it was seen to open. */
  private async getOpenedKey(): Promise<{ password: string; key: string }> {
    const vaultKey = await this.getKey();
    if (!vaultKey || !(await this.exists(vaultKey))) {
      throw new Error(VAULT_ERRORS.noVault);
    }

    const { password } = this;
    if (!password || !password.length) {
      throw new Error(VAULT_ERRORS.vaultLocked);
    }

    // the password may have been changed on another device since
    if (vaultKey.cipher !== this.openedKey) {
      const isRight = await this.opens(vaultKey, password);
      // it was unlocked with another one, or locked, during that
      if (this.password !== password) return await this.getOpenedKey();
      if (!isRight) {
        this.keeping = this.keepTexts(password);
        await this.lock();
        throw new Error(VAULT_ERRORS.vaultLocked);
      }
      this.openedKey = vaultKey.cipher;
    }

    return { password, key: vaultKey.cipher };
  }

  private async isCurrent(password: string) {
    const vaultKey = await this.getKey();
    return !!vaultKey && (await this.opens(vaultKey, password));
  }

  private async opens(data: Cipher<"base64">, password: string) {
    try {
      await this.db.storage().decrypt({ password }, data);
      return true;
    } catch {
      return false;
    }
  }

  /** DA fork: for a version of a locked note that isn't the note's own text. */
  async encryptVersion(noteId: string, content: NoteContent<false>) {
    const password = await this.getVaultPassword();
    const current = await this.db.content.findByNoteId(noteId);
    if (current?.locked) await this.checkText(noteId, current.data, password);
    return this.encrypt(content, password);
  }

  /** DA fork: a note's locked text has to open with the vault's password. */
  private async checkText(
    noteId: string,
    data: Cipher<"base64">,
    password: string
  ) {
    if (this.opened.get(noteId)?.cipher === data.cipher) return;
    if (!(await this.opens(data, password)))
      throw new Error(VAULT_ERRORS.otherPassword);
    this.opened.set(noteId, { cipher: data.cipher });
  }

  private encrypt(content: NoteContent<false>, password: string) {
    return this.db
      .storage()
      .encrypt({ password }, JSON.stringify(content.data));
  }

  async decryptContent(encryptedContent: NoteContent<true>, password?: string) {
    if (!password) password = await this.getVaultPassword();

    if (!isCipher(encryptedContent.data))
      return encryptedContent as unknown as NoteContent<false>;

    const decryptedContent = await this.db
      .storage()
      .decrypt({ password }, encryptedContent.data);

    return <NoteContent<false>>{
      type: encryptedContent.type,
      data: JSON.parse(decryptedContent)
    };
  }

  /**
   * DA fork: nothing is written with a password the vault no longer has. If it
   * was changed on another device during this, it is done again with the new
   * one, or fails as the vault has to be unlocked with that first.
   *
   * Sync brings the notes before the vault. Between the two, a text that this
   * password doesn't open tells of the change, and is left alone: a note saved
   * with the old password would open on no device once the vault is here.
   */
  private async lockNote(item: {
    content?: NoteContent<false>;
    sessionId?: string;
    id: string;
  }) {
    return await this.saving.runExclusive(async () => {
      while (true) {
        const { password, key } = await this.getOpenedKey();
        try {
          return await this.encryptNote(item, password, key);
        } catch (e) {
          if (e instanceof UnknownTextError)
            await this.checkText(item.id, e.data, password);
          else if (!(e instanceof KeyChangedError)) throw e;
        }
      }
    });
  }

  private async encryptNote(
    item: {
      content?: NoteContent<false>;
      sessionId?: string;
      id: string;
    },
    password: string,
    openedKey: string
  ) {
    const vault = await this.db.vaults.default();
    if (!vault) throw new Error(VAULT_ERRORS.noVault);

    const { id, content, sessionId } = item;
    let { type, data } = content || {};

    const adding = !content;
    const source = adding ? await this.db.content.findByNoteId(id) : undefined;
    if (adding) {
      const rawContent = source;
      if (rawContent?.locked) {
        await this.db.relations.add(vault, {
          id,
          type: "note"
        });
        return id;
      }
      // NOTE:
      // At this point, the note already has all the attachments extracted
      // so we should just encrypt it as normal.
      data = rawContent?.data || "<p></p>";
      type = rawContent?.type || "tiptap";
    } else if (data && type) {
      data = await this.db.content.postProcess({
        data,
        type,
        noteId: id
      });
    }

    const encrypted =
      data && type ? await this.encrypt({ data, type }, password) : undefined;
    // DA fork: one time for both, by which other computers know it for one edit
    const dateEdited = Date.now();
    await this.db.transaction(async (tx) => {
      const key = (await tx.vaults.default())?.key;
      if (key?.cipher !== openedKey) throw new KeyChangedError();
      const current = encrypted && (await tx.content.findByNoteId(id));
      if (!(await tx.notes.collection.get(id)))
        throw new Error("The note was deleted.");
      if (
        adding &&
        (current?.id !== source?.id ||
          current?.data !== source?.data ||
          current?.dateEdited !== source?.dateEdited)
      )
        throw new Error("The note changed while locking. Try again.");
      if (
        current?.locked &&
        current.data.cipher !== this.opened.get(id)?.cipher
      )
        throw new UnknownTextError(current.data);

      await tx.notes.add({
        id,
        headline: "",
        dateEdited,
        contentId: encrypted
          ? await tx.content.add({
              noteId: id,
              sessionId,
              data: encrypted,
              dateEdited,
              type
            })
          : undefined
      });

      await tx.relations.add(vault, {
        id,
        type: "note"
      });
      if (adding) await tx.noteHistory.clearSessions(id);
    });
    if (encrypted) this.opened.set(id, { cipher: encrypted.cipher, sessionId });

    return id;
  }

  private async unlockNote(
    noteId: string,
    password?: string,
    perm = false
  ): Promise<NoteContent<false> | undefined> {
    const content = await this.db.content.findByNoteId(noteId);
    if (!content || !content.locked) {
      await this.db.relations
        .to({ id: noteId, type: "note" }, "vault")
        .unlink();
      return content ? { data: content.data, type: content.type } : undefined;
    }
    const decryptedContent = await this.decryptContent(content, password);

    const processed = await this.db.content.preProcess(decryptedContent);
    // DA fork: never stored again with a password the vault no longer has
    if (processed && !perm && (!password || (await this.isCurrent(password)))) {
      if (!password) password = await this.getVaultPassword();
      const encrypted = await this.encrypt(decryptedContent, password);
      await this.db.transaction(async (tx) => {
        // DA fork: not over what came, or was saved, meanwhile
        const latest = await tx.content.findByNoteId(noteId);
        if (!latest?.locked || latest.data.cipher !== content.data.cipher)
          return;
        await tx.content.add({
          noteId,
          sessionId: `${Date.now()}`,
          data: encrypted,
          dateEdited: Date.now(),
          type: decryptedContent.type
        });
      });
    }

    if (perm) {
      await this.db.transaction(async (tx) => {
        const latest = await tx.content.findByNoteId(noteId);
        if (
          !latest?.locked ||
          latest.id !== content.id ||
          latest.data.cipher !== content.data.cipher
        )
          throw new Error("The note changed while unlocking. Try again.");
        await tx.relations.to({ id: noteId, type: "note" }, "vault").unlink();
        await tx.notes.add({
          id: noteId,
          contentId: content.id,
          content: decryptedContent
        });
      });
      return;
    }

    return decryptedContent;
  }

  async getKey() {
    const vault = await this.db.vaults.default();
    return vault?.key;
  }

  async setKey(vaultKey: Cipher<"base64">) {
    const vault = await this.db.vaults.default();
    if (vault) return;
    await this.db.vaults.add({ title: "Default", key: vaultKey });
  }
}
