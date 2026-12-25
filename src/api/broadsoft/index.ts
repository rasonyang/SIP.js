/**
 * The former place of the BroadSoft extension, which is now in `src/extensions/broadsoft`.
 *
 * This file only forwards to it, as applications import from `sip.js/lib/api/broadsoft/index.js`. Nothing else in
 * `src/api` or `src/core` may import it.
 */

export * from "../../extensions/broadsoft/index.js";
