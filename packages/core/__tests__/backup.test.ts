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

import { expect, test, vi } from "vitest";
import { databaseTest, loginFakeUser, TEST_NOTE } from "./utils";
import Database from "../src/api/index.js";
import { FileStorage } from "../src/database/fs.js";
import { uploadAgainIfLost } from "../src/da/lost-files.js";

async function restoreWithDifferentKey(
  db: Database,
  local: { dateUploaded?: number; fileExists: boolean }
) {
  await loginFakeUser(db);

  const hash = await db.attachments.save(
    "iVBORw0KGgoAAAANSUhEUgAAAAEEAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "image/png",
    "test.png"
  );
  if (!hash) throw new Error("Failed to create attachment");
  const attachment = await db.attachments.attachment(hash);
  if (!attachment) throw new Error("Failed to find attachment");
  await db.attachments.collection.update([attachment.id], {
    dateUploaded: local.dateUploaded,
    chunkSize: 1
  });
  if (!local.fileExists) await db.fs().deleteFile(hash, true);

  const attachmentsKey = await db.user?.getAttachmentsKey();
  if (!attachmentsKey) throw new Error("Missing attachments key");
  const backupKey = await db
    .storage()
    .encrypt(attachmentsKey, JSON.stringify({ iv: "a", salt: "b", key: "c" }));

  const skipped = await (db.backup as any).migrateData(
    [
      {
        ...attachment,
        key: backupKey,
        iv: "new-iv",
        salt: "new-salt",
        chunkSize: 4096,
        dateUploaded: undefined
      }
    ],
    6.0,
    attachmentsKey
  );

  return {
    skipped,
    original: attachment,
    restored: await db.attachments.attachment(hash)
  };
}

test("restoring a backup attachment with a different key should keep the uploaded local attachment", () =>
  databaseTest().then(async (db) => {
    const dateUploaded = Date.now();
    const { skipped, original, restored } = await restoreWithDifferentKey(db, {
      dateUploaded,
      fileExists: true
    });

    expect(skipped).toEqual([original.hash]);
    expect(restored?.key).toEqual(original.key);
    expect(restored?.iv).toBe(original.iv);
    expect(restored?.chunkSize).toBe(1);
    expect(restored?.dateUploaded).toBe(dateUploaded);
  }));

test("restoring a backup attachment with a different key should adopt the backup key if local file is unavailable", () =>
  databaseTest().then(async (db) => {
    const { skipped, restored } = await restoreWithDifferentKey(db, {
      fileExists: false
    });

    expect(skipped).toEqual([]);
    expect(restored?.iv).toBe("new-iv");
    expect(restored?.chunkSize).toBe(4096);
    expect(restored?.dateUploaded).toBeFalsy();
  }));

const IMAGE =
  "iVBORw0KGgoAAAANSUhEUgAAAAEEAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function exportBackup(db: Database, mode: "full" | "partial") {
  const files: any[] = [];
  for await (const file of db.backup.export({
    type: "node",
    encrypt: false,
    mode
  }))
    files.push(file);
  const keyFile = files.find((f) => f.path === "attachments/.attachments_key");
  return {
    attachmentsKey: keyFile ? JSON.parse(keyFile.data) : undefined,
    backups: files
      .filter(
        (f) =>
          f.type === "file" &&
          f.path !== ".nnbackup" &&
          !f.path.startsWith("attachments/")
      )
      .map((f) => JSON.parse(f.data))
  };
}

async function importBackup(
  db: Database,
  { attachmentsKey, backups }: Awaited<ReturnType<typeof exportBackup>>
) {
  const skipped: string[] = [];
  for (const backup of backups)
    skipped.push(
      ...((await db.backup.import(backup, { attachmentsKey })) || [])
    );
  return skipped;
}

async function createAccountWithAttachment() {
  const db = await databaseTest();
  await loginFakeUser(db);
  const noteId = await db.notes.add(TEST_NOTE);
  const hash = await db.attachments.save(IMAGE, "image/png", "test.png");
  if (!hash) throw new Error("Failed to create attachment");
  return { db, noteId, hash };
}

test("restoring a partial backup from another account should skip its attachments", async () => {
  const { db: other, noteId, hash } = await createAccountWithAttachment();
  const db = await databaseTest();
  await loginFakeUser(db);

  const skipped = await importBackup(db, await exportBackup(other, "partial"));

  expect(skipped).toEqual([hash]);
  expect(await db.notes.note(noteId)).toBeDefined();
  expect(await db.attachments.attachment(hash)).toBeUndefined();
});

test("restoring a full backup with an undecryptable attachment key should restore everything else", async () => {
  const { db: other, hash } = await createAccountWithAttachment();
  const db = await databaseTest();
  await loginFakeUser(db);
  await db.attachments.collection.upsert(
    (await other.attachments.attachment(hash))!
  );
  const noteId = await db.notes.add({ ...TEST_NOTE, title: "local note" });

  const target = await databaseTest();
  await loginFakeUser(target);
  const skipped = await importBackup(target, await exportBackup(db, "full"));

  expect(skipped).toEqual([hash]);
  expect(await target.notes.note(noteId)).toBeDefined();
  expect(await target.attachments.attachment(hash)).toBeUndefined();
});

test("restoring a full backup should re-upload an attachment whose file is lost everywhere", async () => {
  const { db, hash } = await createAccountWithAttachment();
  const attachment = (await db.attachments.attachment(hash))!;
  await db.attachments.collection.update([attachment.id], {
    dateUploaded: Date.now()
  });
  const backup = await exportBackup(db, "full");
  await db.fs().deleteFile(hash, true);
  vi.spyOn(FileStorage.prototype, "getUploadedFileSize").mockResolvedValue(0);

  const skipped = await importBackup(db, backup);
  expect(await uploadAgainIfLost(db, hash)).toBe(true);

  expect(skipped).toEqual([]);
  expect((await db.attachments.attachment(hash))?.dateUploaded).toBeFalsy();
  vi.restoreAllMocks();
});

// DA fork
test("a backup is restored in a transaction without asking the server anything", async () => {
  const { db, hash } = await createAccountWithAttachment();
  const attachment = (await db.attachments.attachment(hash))!;
  const dateUploaded = Date.now();
  await db.attachments.collection.update([attachment.id], { dateUploaded });
  const { attachmentsKey, backups } = await exportBackup(db, "full");
  await db.fs().deleteFile(hash, true);
  const size = vi
    .spyOn(FileStorage.prototype, "getUploadedFileSize")
    // as the app's own does it
    .mockImplementation(async () => {
      await db.tokenManager.getAccessToken();
      return 1;
    });

  await db.transaction(async (tx) => {
    for (const backup of backups)
      await tx.backup.import(backup, { attachmentsKey });
  });
  expect(size).not.toHaveBeenCalled();
  expect((await db.attachments.attachment(hash))?.dateUploaded).toBeTruthy();

  expect(await uploadAgainIfLost(db, hash)).toBe(true);
  expect((await db.attachments.attachment(hash))?.dateUploaded).toBeTruthy();
  size.mockResolvedValue(-1); // offline: it is looked at when it is uploaded
  expect(await uploadAgainIfLost(db, hash)).toBe(false);
  expect((await db.attachments.attachment(hash))?.dateUploaded).toBeFalsy();
  vi.restoreAllMocks();
});

test("a full backup names the files it doesn't have, and isn't noted as made", () =>
  databaseTest().then(async (db) => {
    await loginFakeUser(db);
    const save = (data: string, name: string) =>
      db.attachments.save(
        Buffer.from(data).toString("base64"),
        "text/plain",
        name
      );
    const [here, gone] = [
      await save("here", "here.txt"),
      await save("gone", "gone.txt")
    ];
    vi.spyOn(FileStorage.prototype, "downloadFile").mockImplementation(
      async (_group, hash) => hash === here
    );
    const files: string[] = [];
    for await (const output of db.backup.export({
      type: "web",
      mode: "full",
      keepTime: true
    }))
      if (output.type !== "file")
        files.push(
          `${output.type} ${
            output.type === "missing" ? output.filename : output.hash
          }`
        );
    vi.restoreAllMocks();
    expect(files.sort()).toEqual([`attachment ${here}`, "missing gone.txt"]);
    expect(gone).toBeTruthy();
    expect(await db.backup.lastBackupTime()).toBeFalsy();
  }));
