# UI SDK browser code

The workspace bundle includes `@ui-sdk/core` and `@ui-sdk/web`, both pinned
to `0.1.0-beta.19` in `package.json` and `package-lock.json`. Upstream:
https://github.com/vercel-labs/ui. License: Apache-2.0, reproduced in LICENSE.

Run `npm ci` and `npm run build:web` to rebuild `assets/web/app.bundle.js`
from the workspace modules and those exact packages. `npm run check:web`
checks byte-for-byte reproducibility. The output retains upstream legal
comments. esbuild is a development tool; deployment and normal Zig builds
read the committed bundle and need no JavaScript package installation.
