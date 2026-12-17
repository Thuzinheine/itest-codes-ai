# The `api/index.js` entry must stay comment-free

Vercel uploads a serverless function with only the files it can trace from
the entry point. Its tracer (the same `@vercel/nft` you can install locally)
stops following imports when it meets certain text, and what it stops on is
easy to reintroduce by accident:

- an **indented block comment** (`  /** … */`) anywhere after the first
  import,
- an `import type` line,
- the literal text `import(` — even inside a comment or a string.

When any of those appear, the trace returns 2 files instead of 3 and
`server.ts` is silently left out of the upload. The function then dies at
module load, before a single route exists, and the error surfaces as
`FUNCTION_INVOCATION_FAILED` with no stack for the handler's own try/catch
to report.

That is why `api/index.js` carries no comments at all. If you must
document it, write it here. Reproduce a check with:

```js
const { nodeFileTrace } = require("@vercel/nft");
const list = [...(await nodeFileTrace(["api/index.js"], { base: "." })).fileList];
console.log(list.length, list.some((f) => f.endsWith("server.js")));
// expected: 3 true
```

The entry is plain JavaScript on purpose: the tracer does not follow
TypeScript, and it imports `../server.js`, which `npm run build:web`
compiles from `server.ts` before the function is traced. It must not name a
`.ts` file, or the upload includes source the runtime has to strip.

Also keep `vite` out of `server.ts`. A bundler follows an `await
import("vite")` and pulls Vite's per-platform native binaries into the
output, which fails the function build on the platform. The dev middleware
lives in `dev-server.ts` for that reason.
