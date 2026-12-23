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

import { createHash, randomUUID } from "crypto";
import {
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile
} from "fs/promises";
import path from "path";
import {
  ACCOUNT,
  COMPUTER,
  LAYOUT,
  MAX_PACK,
  PACK,
  PART,
  PART_IS_OLD
} from "../layout";
import { Wire, WireError } from "./wire";

/** A computer's packs, as it last had them itself. */
export type Index = { seq: number; packs: string[] };
/** Account, then computer. */
export type Indexes = Record<string, Record<string, Index>>;
type Wanted = [account: string, computer: string, name: string];

const INDEX = "index.json";
const MOST = 20_000;

/**
 * This computer's copy of every computer's packs, in the layout the folder
 * transport uses, so that history sync reads and writes it as it does any
 * folder. Two computers that connect make their copies the same, those of a
 * third computer included.
 *
 * Only the computer that wrote packs says which of them there still are: its
 * index has a number that goes up with each change, and the highest holds.
 */
export class Packs {
  private readonly root: string;
  /** Files that exchanges now going on are about, by path: how many of them. */
  private readonly reserved = new Map<string, number>();
  /** Files that would have been removed, but were reserved. */
  private readonly spared = new Set<string>();
  constructor(folder: string, private readonly own: string) {
    this.root = path.join(folder, ...LAYOUT);
  }

  /** Removes what writes left behind that broke off, as when the power went. */
  async tidy() {
    for (const account of await names(this.root, ACCOUNT))
      for (const computer of await names(this.at(account), COMPUTER))
        await removeOldParts(this.at(account, computer));
  }

  async indexes(): Promise<Indexes> {
    const all: Indexes = {};
    for (const account of await names(this.root, ACCOUNT)) {
      all[account] = {};
      for (const computer of await names(this.at(account), COMPUTER))
        all[account][computer] =
          computer === this.own
            ? await serialized(this.at(account, computer), () =>
                this.ownIndex(account)
              )
            : await this.index(account, computer);
    }
    return all;
  }

  /**
   * Keeps the files of these indexes until the exchange they came with is over,
   * whether it has fetched them yet or not: another that is slower, and has an
   * older index, would take them for replaced ones. Call the returned function
   * at the end, however it ended.
   */
  reserve(theirs: Indexes) {
    const files: { file: string; account: string; computer: string }[] = [];
    for (const [account, computer, index] of each(theirs)) {
      if (computer === this.own) continue;
      for (const name of new Set(index.packs)) {
        const file = path.join(this.at(account, computer), name);
        files.push({ file, account, computer });
        this.reserved.set(file, (this.reserved.get(file) || 0) + 1);
      }
    }
    return async () => {
      for (const { file } of files) {
        const others = (this.reserved.get(file) || 1) - 1;
        if (others) this.reserved.set(file, others);
        else this.reserved.delete(file);
      }
      for (const { file, account, computer } of files)
        if (this.spared.has(file) && !this.reserved.has(file))
          await serialized(this.at(account, computer), async () => {
            if (this.reserved.has(file) || !this.spared.delete(file)) return;
            const { packs } = await this.index(account, computer);
            if (!packs.includes(path.basename(file)))
              await rm(file, { force: true });
          });
    };
  }

  /** What this computer lacks of what another has. */
  async lacking(theirs: Indexes): Promise<Wanted[]> {
    const wanted: Wanted[] = [];
    for (const [account, computer, index] of each(theirs)) {
      if (computer === this.own) continue;
      const { seq } = await this.index(account, computer);
      if (index.seq < seq) continue;
      const have = new Set(await names(this.at(account, computer), PACK));
      for (const name of index.packs)
        if (!have.has(name)) wanted.push([account, computer, name]);
    }
    return wanted.slice(0, MOST);
  }

  /** Once everything lacking has come: what each computer has since removed goes. */
  async settle(theirs: Indexes) {
    for (const [account, computer, index] of each(theirs)) {
      await serialized(this.at(account, computer), async () => {
        const known = await this.index(account, computer);
        if (computer === this.own) {
          // this computer was set back to an earlier state: go on after it
          const mine = await this.ownIndex(account);
          if (index.seq >= mine.seq && !isSame(index.packs, mine.packs))
            await this.save(account, computer, {
              ...mine,
              seq: index.seq + 1
            });
          return;
        }
        if (index.seq <= known.seq) return;
        const folder = this.at(account, computer);
        const have = await names(folder, PACK);
        if (!index.packs.every((name) => have.includes(name))) return;
        await this.save(account, computer, index);
        const kept = new Set(index.packs);
        // One of an exchange that broke off, and since replaced, goes too. What
        // another exchange is about stays: it may be of a newer index.
        for (const name of have) {
          const file = path.join(folder, name);
          if (kept.has(name)) continue;
          if (this.reserved.has(file)) this.spared.add(file);
          else await rm(file, { force: true });
        }
      });
    }
  }

  async send(wire: Wire, wanted: unknown) {
    if (!Array.isArray(wanted) || wanted.length > MOST) throw unexpected();
    for (const item of wanted) {
      if (!isWanted(item)) throw unexpected();
      const [account, computer, name] = item;
      // one replaced meanwhile goes as nothing
      const bytes = await readFile(
        path.join(this.at(account, computer), name)
      ).catch(() => Buffer.alloc(0));
      await wire.sendBytes(bytes.length > MAX_PACK ? Buffer.alloc(0) : bytes);
    }
  }

  async receive(wire: Wire, wanted: Wanted[]) {
    let count = 0;
    const files = wanted.map(([account, computer, name]) =>
      path.join(this.at(account, computer), name)
    );
    for (const file of files) {
      const bytes = await wire.receiveBytes();
      // a pack's name has its hash: a damaged one is asked for again later
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (!file.endsWith(`-${hash.slice(0, 24)}.nnh`)) continue;
      await put(file, bytes);
      count++;
    }
    return count;
  }

  private at = (...names: string[]) => path.join(this.root, ...names);

  private async ownIndex(account: string): Promise<Index> {
    const known = await this.index(account, this.own);
    const packs = (await names(this.at(account, this.own), PACK)).sort();
    if (isSame(known.packs, packs)) return known;
    const index = { seq: known.seq + 1, packs };
    await this.save(account, this.own, index);
    return index;
  }

  private async index(account: string, computer: string): Promise<Index> {
    try {
      const index = JSON.parse(
        await readFile(path.join(this.at(account, computer), INDEX), "utf8")
      );
      if (isIndex(index)) return index;
    } catch {
      // there is none yet
    }
    return { seq: 0, packs: [] };
  }

  private save(account: string, computer: string, index: Index) {
    return put(
      path.join(this.at(account, computer), INDEX),
      Buffer.from(JSON.stringify(index))
    );
  }
}

/** Hold one queue per computer for index changes and per file for writes. */
const queues = new Map<string, Promise<void>>();
async function serialized<T>(path: string, operation: () => Promise<T>) {
  const previous = queues.get(path) || Promise.resolve();
  const result = previous.then(operation);
  const tail = result.then(
    () => undefined,
    () => undefined
  );
  queues.set(path, tail);
  try {
    return await result;
  } finally {
    if (queues.get(path) === tail) queues.delete(path);
  }
}

/** A complete file becomes visible in a single rename. */
export function put(file: string, bytes: Buffer) {
  return serialized(file, async () => {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const part = path.join(
      path.dirname(file),
      `.${path.basename(file)}.${randomUUID()}.part`
    );
    try {
      await writeFile(part, bytes, { mode: 0o600, flag: "wx" });
      const handle = await open(part, "r");
      await handle.sync().finally(() => handle.close());
      await rename(part, file);
    } catch (error) {
      await rm(part, { force: true }).catch(() => undefined);
      throw error;
    }
  });
}

export async function removeOldParts(folder: string) {
  for (const name of await names(folder, PART)) {
    const part = path.join(folder, name);
    const { mtimeMs } = await stat(part).catch(() => ({ mtimeMs: Infinity }));
    if (Date.now() - mtimeMs > PART_IS_OLD) await rm(part, { force: true });
  }
}

async function names(folder: string, like: RegExp) {
  try {
    return (await readdir(folder)).filter((name) => like.test(name));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

const unexpected = () =>
  new WireError("The other computer sent something unexpected.");

const isSame = (a: string[], b: string[]) =>
  a.length === b.length &&
  [...a].sort().every((x, i) => x === [...b].sort()[i]);

const isIndex = (index: any): index is Index =>
  Number.isSafeInteger(index?.seq) &&
  index.seq >= 0 &&
  Array.isArray(index.packs) &&
  index.packs.length <= MOST &&
  index.packs.every(
    (name: unknown) => typeof name === "string" && PACK.test(name)
  );

const isWanted = (item: any): item is Wanted =>
  Array.isArray(item) &&
  item.length === 3 &&
  item.every((part) => typeof part === "string") &&
  ACCOUNT.test(item[0]) &&
  COMPUTER.test(item[1]) &&
  PACK.test(item[2]);

function* each(indexes: Indexes): Generator<[string, string, Index]> {
  for (const [account, computers] of Object.entries(indexes || {})) {
    if (!ACCOUNT.test(account)) continue;
    for (const [computer, index] of Object.entries(computers || {}))
      if (COMPUTER.test(computer) && isIndex(index))
        yield [account, computer, index];
  }
}
