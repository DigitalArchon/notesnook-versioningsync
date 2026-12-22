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

import { initTRPC } from "@trpc/server";
import { observable } from "@trpc/server/observable";
import { app } from "electron";
import path from "path";
import { z } from "zod";
import { Peers, PeersState } from "./peers";
import { Tor } from "./process";

let made: Peers | undefined;

/** Nothing of it exists, and no tor runs, until the window asks for it. */
export function peers() {
  if (made) return made;
  const home = path.join(app.getPath("userData"), "da-tor");
  const sockets = path.join(
    process.env.XDG_RUNTIME_DIR || home,
    "notesnook-da",
    "tor"
  );
  made = new Peers(
    new Tor(path.join(home, "tor"), sockets),
    path.join(home, "computers.json"),
    path.join(home, "history"),
    sockets
  );
  app.once("will-quit", () => made?.stop());
  return made;
}

const t = initTRPC.create();
export const torRouter = t.router({
  start: t.procedure
    .input(
      z.object({
        id: z.string().regex(/^[a-z0-9]{8,32}$/),
        name: z.string().min(1).max(100)
      })
    )
    .mutation(({ input }) => peers().start(input)),
  stop: t.procedure.mutation(() => made?.stop()),
  state: t.procedure.subscription(() =>
    observable<PeersState>((emit) => {
      const next = (state: PeersState) => emit.next(state);
      peers().on("state", next);
      next(peers().state());
      return () => peers().off("state", next);
    })
  ),
  /** Packs came from another computer. */
  received: t.procedure.subscription(() =>
    observable<number>((emit) => {
      const next = () => emit.next(Date.now());
      peers().on("received", next);
      return () => peers().off("received", next);
    })
  ),
  syncNow: t.procedure.mutation(() => peers().syncNow()),
  showCode: t.procedure.mutation(() => void peers().showCode()),
  cancelCode: t.procedure.mutation(() => peers().cancelCode()),
  useCode: t.procedure
    .input(z.object({ code: z.string().max(60) }))
    .mutation(({ input }) => peers().useCode(input.code)),
  cancelUse: t.procedure.mutation(() => peers().cancelUse()),
  remove: t.procedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => peers().remove(input.id))
});
