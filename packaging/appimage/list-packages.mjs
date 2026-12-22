// The packages apps/web and apps/desktop are built from, themselves included: every one reached
// through "file:" dependencies, as upstream's scripts/bootstrap.mjs finds them. One path a line.
import { readFileSync } from "node:fs";
import path from "node:path";

const found = new Set();
const visit = (dir) => {
  if (found.has(dir)) return;
  found.add(dir);
  const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
  for (const kind of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"])
    for (const version of Object.values(pkg[kind] || {}))
      if (version.startsWith("file:")) visit(path.resolve(dir, version.slice(5)));
};
for (const app of ["apps/web", "apps/desktop"]) visit(path.resolve(app));
console.log([...found].map((dir) => path.relative(".", dir)).sort().join("\n"));
