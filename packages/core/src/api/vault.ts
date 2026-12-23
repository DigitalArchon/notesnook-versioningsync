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
  wrongPassword: "ERR_WRONG_PASSWORD"
};

/** DA fork */
export type KeptEdit = {
  id: string;
  content: NoteContent<false>;
  sessionId?: string;
  date: number;
};

/** DA fork: the vault got another key while something was being encrypted. */
class KeyChangedError extends Error {}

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
   * one. They are saved once it is open, and only ever kept in memory.
   */
  private readonly kept = new Map<string, KeptEdit>();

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
    });
  }

  get unlocked() {
    return !!this.vaultPassword;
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
  hasKeptEdit(noteId: string) {
    return this.kept.has(noteId);
  }

  private async saveKept() {
    for (const edit of [...this.kept.values()]) {
      this.kept.delete(edit.id);
      try {
        await saveKeptEdit(this.db, edit);
      } catch (e) {
        logger.error(e, "Couldn't save an edit from before the vault locked");
        if (!this.kept.has(edit.id)) this.kept.set(edit.id, edit);
      }
    }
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
        await this.db.relations.unlink(vault, { id: noteId, type: "note" });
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
    await this.db.noteHistory.clearSessions(noteId);
  }

  /**
   * Permanently unlocks (remove from vault) a note
   */
  async remove(noteId: string, password: string) {
    await this.unlockNote(noteId, password, true);

    await this.db.relations.to({ id: noteId, type: "note" }, "vault").unlink();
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

    const content = await this.unlockNote(
      noteId,
      password || this.password,
      false
    );

    if (password) {
      try {
        await this.unlock(password);
      } catch {}
    }

    return { ...note, content };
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
    // roll over erase timer
    this.startEraser();
    const { id, sessionId, content } = note;
    try {
      return await this.lockNote(note);
    } catch (e) {
      if (content && (e as Error).message === VAULT_ERRORS.vaultLocked)
        this.kept.set(id, { id, sessionId, content, date: Date.now() });
      throw e;
    }
  }

  async exists(vaultKey?: Cipher<"base64">) {
    if (!vaultKey) vaultKey = await this.getKey();
    return !!vaultKey && isCipher(vaultKey);
  }

  // Private & internal methods

  private async getVaultPassword() {
    const vaultKey = await this.getKey();
    if (!vaultKey || !(await this.exists(vaultKey))) {
      throw new Error(VAULT_ERRORS.noVault);
    }

    if (!this.password || !this.password.length) {
      throw new Error(VAULT_ERRORS.vaultLocked);
    }

    // DA fork: the password may have been changed on another device since
    if (vaultKey.cipher !== this.openedKey) {
      try {
        await this.checkPassword(this.password);
      } catch {
        await this.lock();
        throw new Error(VAULT_ERRORS.vaultLocked);
      }
    }

    return this.password;
  }

  /** DA fork: with the vault's password, for a version that isn't the note's. */
  async encryptVersion(content: NoteContent<false>) {
    return this.encrypt(content, await this.getVaultPassword());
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
   */
  private async lockNote(item: {
    content?: NoteContent<false>;
    sessionId?: string;
    id: string;
  }) {
    return await this.saving.runExclusive(async () => {
      while (true) {
        const password = await this.getVaultPassword();
        try {
          return await this.encryptNote(item, password);
        } catch (e) {
          if (!(e instanceof KeyChangedError)) throw e;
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
    password: string
  ) {
    const vault = await this.db.vaults.default();
    if (!vault) throw new Error(VAULT_ERRORS.noVault);

    const { id, content, sessionId } = item;
    let { type, data } = content || {};

    const locked = await this.db.relations.from(vault, "note").has(id);

    // Case: when note is being newly locked
    if (!locked && (!data || !type)) {
      const rawContent = await this.db.content.findByNoteId(id);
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
      if (key?.cipher !== this.openedKey) throw new KeyChangedError();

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
    });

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

    if (await this.db.content.preProcess(decryptedContent)) {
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
      await this.db.relations
        .to({ id: noteId, type: "note" }, "vault")
        .unlink();
      await this.db.notes.add({
        id: noteId,
        contentId: content.id,
        content: decryptedContent
      });
      // await this.db.content.add({ id: note.contentId, data: content });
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
