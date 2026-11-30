/**
 * Host entry, in both the source plane and the artifact plane.
 *
 * A source-launched harness maps a plugin's built entry (`lib/index.js`) onto the source plane
 * (`src/index.js`) and imports that path, so a package whose implementation is compiled still
 * needs a file at this exact location. `package.json` `main` and `exports` name this file, so a
 * built harness and a source-launched one take the same route; `lib/` holds the implementation.
 *
 * `npm run build` produces the re-exported modules. This file needs no build step.
 */

export { default } from '../lib/index.js'
export * from '../lib/index.js'
