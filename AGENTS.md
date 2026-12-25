# SIP.js fork

A fork of [onsip/SIP.js](https://github.com/onsip/SIP.js), maintained on its own, with extensions for BroadSoft and FreeSWITCH.

## Layout

- `src/core`: SIP messages, transactions and dialogs
- `src/api`: the public API (`UserAgent`, `Session`, `Invitation`)
- `src/extensions/broadsoft`: the BroadSoft extension. Parts of it are still in `src/api/broadsoft` (#14)
- `src/platform/web`: WebRTC, the WebSocket transport, `SessionManager` and `SimpleUser`
- `test`: Jasmine specs, with fakes in `test/support`
- `chrome-extension`: a separate project which builds from `../src`
- `lib`, `dist` and `src/grammar/pegjs/dist` are generated. Do not edit them.

## Commands

- `npm run build` lints and writes `lib/`.
- `npm test` runs all specs in headless Chrome. They import from `lib/`, so build first.

## Rules

- Keep the public API compatible, including paths such as `sip.js/lib/api/...`, which applications import directly.
- No runtime dependencies, and no side effects on import.
- Keep the difference from upstream small: do not reformat or tidy up code which the change does not need.
- A bug fix comes with a spec which fails without it.
- `main` takes pull requests only, and the check `test` must be green. For releases see `RELEASE.md`.
