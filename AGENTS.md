# SIP.js fork

A fork of [onsip/SIP.js](https://github.com/onsip/SIP.js), maintained on its own, with extensions for BroadSoft and FreeSWITCH. It does not merge from upstream any more; a fix from there which is needed is ported by hand.

## Layout

- `src/core`: SIP messages, transactions and dialogs
- `src/api`: the public API (`UserAgent`, `Session`, `Invitation`)
- `src/extensions/broadsoft`: the BroadSoft extension. `src/api/broadsoft` only forwards to it
- `src/platform/web`: WebRTC, the WebSocket transport, `SessionManager` and `SimpleUser`
- `test`: Vitest specs, with fakes in `test/support`
- `lib`, `dist` and `src/grammar/pegjs/dist` are generated. Do not edit them.

## Commands

- `npm run build` lints and writes `lib/`.
- `npm test` runs all specs. They import from `lib/`, so build first. They run in Vitest, in Node. A new spec which needs WebRTC runs in Chrome, so add it to `webrtc` in `vitest.config.mjs`.

## Rules

- Audio first: in principle the library is for audio calls, and video has low priority. Rank, scope and test work by what it does to audio calls. A fix which only concerns video comes last, and there are no new video features.
- Keep the public API compatible, including paths such as `sip.js/lib/api/...`, which applications import directly. What is deprecated is removed in a major release, with its replacement in `CHANGELOG.md`.
- The library is for browsers only: Chrome, Edge and Safari. No CommonJS build, and no code for other browsers.
- No runtime dependencies, and no side effects on import.
- `peggy` stays at 1.2 and `ts-pegjs` at 1.2. They run only in the build. With `peggy` 3 and `ts-pegjs` 4, `grammar.js` grows from 72 KB to 946 KB, as they no longer optimise for size.
- No legacy: remove what is outdated or unused, do not work around it. Code does not stay as it is only because upstream has it.
- One subject for each pull request: cleaning up and reformatting get their own.
- A bug fix comes with a spec which fails without it.
- `main` takes pull requests only, and the check `test` must be green. For releases see `RELEASE.md`.
