// Client bundle for the space.
//
// Bundling is owned by the SDK so every space produces an identical
// production-mode React bundle. See @hatch/space-sdk/build for the
// canonical Bun.build() configuration (entrypoint, outdir, NODE_ENV
// define, asset naming, tailwind plugin).

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "vite";

// The Muse SDK owned this step. Vite produces the client/dist bundle,
// including the avatar images and theme. The service worker then precaches
// that shell so the phone can open it offline.
await build();

const dist = path.resolve("client/dist");
function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else if (name !== "sw.js") files.push("/" + path.relative(dist, full).split(path.sep).join("/"));
  }
  return files;
}
const shell = ["/", ...walk(dist).filter((file) => file !== "/index.html")];
const swPath = path.join(dist, "sw.js");
const source = readFileSync(swPath, "utf8");
const stamped = source.replace(/const SHELL = \[[\s\S]*?\];/, `const SHELL = ${JSON.stringify(shell, null, 2)};`);
writeFileSync(swPath, stamped);
