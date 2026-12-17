/**
 * Compiles the server modules to plain JavaScript.
 *
 * Run by `npm run build` and `npm run build:web`. The output is what the
 * deployed function actually loads, so the runtime never has to read a
 * .ts file: type stripping is a fairly recent Node feature, and relying on
 * it would make the deploy depend on the platform's exact runtime version.
 *
 * The esbuild *CLI shim* is deliberately not used. It is a Node script on
 * Windows but a `#!/bin/sh` script everywhere else, so running it with
 * `node ./node_modules/esbuild/bin/esbuild` dies on Linux with a
 * SyntaxError over the shell script's own bytes. The JavaScript API is the
 * same program on every platform.
 */
import { build } from "esbuild";

const shared = {
  format: "esm",
  platform: "node",
  // Everything that comes from node_modules stays a real import, so the
  // upload tracer follows it and the function ships its dependencies.
  packages: "external",
  logLevel: "warning",
};

await Promise.all([
  // Bundled: everything server.ts imports — the team-name validator and the
  // JSON snapshot it falls back to — must live inside server.js. The
  // serverless tracer follows the entry file, not the source tree, and a
  // relative `.ts` import left in the output only worked while Node happened
  // to strip types. node_modules stay external (`packages: "external"`).
  build({ ...shared, bundle: true, entryPoints: ["server.ts"], outfile: "server.js" }),
  // Left unbundled on purpose: it imports ./server.js, which the build above
  // has just produced. Bundling it here would race that output on a clean
  // checkout.
  build({ ...shared, entryPoints: ["index.server.ts"], outfile: "index.server.js" }),
]);

console.log("compiled server.ts -> server.js, index.server.ts -> index.server.js");
