# Changelog

This fork is maintained on its own and has versions of its own, starting with `0.22.0`. It is released on GitHub only, see [RELEASE.md](RELEASE.md).

## 1.0.1

Fixes since `1.0.0`. No option, name or path has changed, so an application which runs with `1.0.0` needs no change.

### Fixed

- With `keepAliveInterval` set, a connection which dies without a `close` event is reported as lost: if a keep-alive is not answered within `keepAliveDebounce` seconds, 10 by default, `onDisconnect` is called with an error, and the application can reconnect. **This needs a server which answers the keep-alive with a single CRLF.** With one which never does, nothing changes. `SessionManager` ends its calls on such an error, as on every other loss of the connection. ([#60](https://github.com/rasonyang/SIP.js/issues/60))
- `SessionManager` notices a hold or a resume which it did not start, for example one of the BroadSoft helpers: `isHeld()` is right, `onCallHold` is called for each change, and `hold()` and `unhold()` can be mixed with the helpers. ([#10](https://github.com/rasonyang/SIP.js/issues/10))
- An anonymous call no longer gives the caller's name away in the requests after the first INVITE. Every request of a call which the application starts has the display name of the first INVITE in From, also one set with `from.displayName`. ([#55](https://github.com/rasonyang/SIP.js/issues/55))
- The INVITE after a REFER has `Contact` and `Allow` once, and `Replaces` and `Referred-By` of an earlier REFER no longer go on to the next one. `makeInviter()` does not change the options it gets. ([#56](https://github.com/rasonyang/SIP.js/issues/56))
- After a refused upgrade to video the camera is released, and later offers have audio only. Video can be asked for again. ([#7](https://github.com/rasonyang/SIP.js/issues/7))

### Changed

- The default `User-Agent` header is `SIP.js/1.0.1`.

### Known issues

None of them is new, `1.0.0` has them too.

- [#8](https://github.com/rasonyang/SIP.js/issues/8): audio is lost when video in the first media section is removed or paused.
- [#50](https://github.com/rasonyang/SIP.js/issues/50): a `Publisher` throws an error which the application cannot catch when a response does not fit its state, for example the second of two refused ones.
- [#61](https://github.com/rasonyang/SIP.js/issues/61): a re-INVITE of the peer which arrives while our own is being prepared can end the call, or leave it without audio.
- [#65](https://github.com/rasonyang/SIP.js/issues/65): **a muted or held call is heard again** after a re-INVITE which opens a new microphone, for example with other audio constraints or with video. `isMuted()` is still `true`.
- [#66](https://github.com/rasonyang/SIP.js/issues/66): **a transfer gives the address of an anonymous caller away**, in `Referred-By`.
- [#67](https://github.com/rasonyang/SIP.js/issues/67): **the peer can put headers of its own into the INVITE after its REFER.** To avoid it, set `onRefer` in the delegate of the session, and reject the referral if `replaces` contains `%0D` or `%0A`, in either case, or cannot be decoded, or if `referredBy` contains a CR or LF.
- [#68](https://github.com/rasonyang/SIP.js/issues/68), [#69](https://github.com/rasonyang/SIP.js/issues/69): the INVITE after a REFER still has the `Replaces` and the `to` which the application gave for the first call. To avoid it, set `onRefer`, and pass options without them to `makeInviter()`.
- [#70](https://github.com/rasonyang/SIP.js/issues/70): `SessionManager` can report DTMF for the wrong call if two sessions have the same delegate object.
- [#71](https://github.com/rasonyang/SIP.js/issues/71): a cancelled call still rings at the callee if the 401 or 407 arrives after `cancel()`.
- [#74](https://github.com/rasonyang/SIP.js/issues/74): a refused re-INVITE, for example a hold, ends the call if the peer has rejected its video section before.

## 1.0.0

One fix since `0.23.0`. No option, name or path has changed, so an application which runs with `0.23.0` needs no change. From `0.22.0`, see also what `0.23.0` removed.

### Fixed

- A NOTIFY which arrives after an incoming call was declined or cancelled, but before the peer's ACK, is answered with a 481. It got no response before. The application is not told. ([#23](https://github.com/rasonyang/SIP.js/issues/23))

### Changed

- The default `User-Agent` header is `SIP.js/1.0.0`.

### Known issues

None of them is new, `0.22.0` and `0.23.0` have them too.

- [#7](https://github.com/rasonyang/SIP.js/issues/7): after a refused upgrade to video the camera stays on, and every later offer has video again.
- [#8](https://github.com/rasonyang/SIP.js/issues/8): audio is lost when video in the first media section is removed or paused.
- [#10](https://github.com/rasonyang/SIP.js/issues/10): `SessionManager` and the BroadSoft helpers do not know of each other's hold. Resume a call in the way it was held.
- [#50](https://github.com/rasonyang/SIP.js/issues/50): a `Publisher` throws an error which the application cannot catch when a response does not fit its state, for example the second of two refused ones.
- [#55](https://github.com/rasonyang/SIP.js/issues/55): **an anonymous call gives the caller's name away.** Only the first INVITE is anonymous, the later requests of the call have the `displayName` of the user agent in From. To avoid it, leave that option empty and set `from.displayName` for the other calls.
- [#56](https://github.com/rasonyang/SIP.js/issues/56): the INVITE after a REFER can have `Contact` and `Allow` twice, and after a second REFER in the same call also `Replaces` and `Referred-By` of the first. To avoid it, set `onRefer` in the delegate of the session, and pass a new options object to `makeInviter()` each time.

## 0.23.0

What was deprecated is removed. An application which uses none of it sends the same messages as before, except for what is under "Fixed" and "Changed".

### Added

- `from` and `to` in the options of `Inviter`, `Messager`, `Registerer` and `Publisher`: the URI and the display name in the From and the To header, each of the new type `RequestParty`, `{ uri?: URI; displayName?: string }`. An empty `displayName` sends no name, and without one the name of the user agent is sent in From. An anonymous call ignores `from`.
- `contentType` in `PublisherPublishOptions`: the type of the content which is published. The default is `text/plain`. Content which is sent again after a 412 or a 423 has the type it had.
- `remoteControlEvents` in `UserAgentOptions`: the events of a NOTIFY with which the server controls the phone. Within a call these are passed to the application also before the session is established, and are assigned by their Call-ID and From tag if their To tag matches no dialog. The default is `["talk", "hold"]`, as before; with an empty array no event is treated in this way.

### Fixed

- After a 3xx response to a re-INVITE the session is as it was before, like after a refused one, and either side can send the next re-INVITE. Before, every further one failed until the end of the call. The application is told through `onRedirect` of the `requestDelegate`, once the session is restored. This includes `hold()` and `unhold()` of `SessionManager` and `SimpleUser`. ([#6](https://github.com/rasonyang/SIP.js/issues/6))
- A NOTIFY other than `Event: talk` and `Event: hold` which arrives before an incoming call is established is answered with a 200 again. In `0.22.0` it got no response. The application is not told. ([#12](https://github.com/rasonyang/SIP.js/issues/12))
- A call no longer gets stuck because the first `RSeq` of a reliable provisional response is 0, which was so in about one of 10,000. It starts at 1, and a 0 from `0.22.0` or earlier is acknowledged. ([#35](https://github.com/rasonyang/SIP.js/issues/35))

### Changed

- The tags in `sipExtensionExtraSupported` are sent as given. Before, the ones which are not registered were dropped without a word.
- The library is published as ES2022, where it was ES2017, and supports Chrome and Edge from version 94 and Safari from 16.4. **Build tools which do not know ES2022 have to transform it.** Class fields are native now, which can matter to a class which extends one of the library: a field declared without a value exists from the start, as `undefined`.
- `BroadSoft` is exported from `sip.js` and from `sip.js/lib/api/broadsoft/index.js` as before, but no longer from `sip.js/lib/api/index.js`. The other files in `sip.js/lib/api/broadsoft` are now in `sip.js/lib/extensions/broadsoft`.
- Installing from git needs Node 22.18, 24.11 or 26 and later.
- The default `User-Agent` header is `SIP.js/0.23.0`.

### Removed

**TypeScript reports a removed option only where it is written in an object literal**, not in a variable which is passed on, and never within `transportOptions`, which has no type. An option which is still given is ignored without a word, and this is what you notice:

- `wsServers` without `server`: the user agent is not created, the constructor throws "Invalid WebSocket Server URL".
- `reconnectionAttempts` of the user agent, or `maxReconnectionAttempts` of the transport: **it no longer reconnects**.
- `instanceId` of the registerer: the REGISTER has no `reg-id` and no `+sip.instance`.
- `params`: From and To have what they have without it.
- `contentType` in the constructor of the publisher: the content is sent as `text/plain`.
- `hackIpInContact`: the host in Contact and Via is `viaHost`, by default a random name in `.invalid`.
- `hackViaTcp`: Via has the protocol of the transport.
- `renderbody` and `rendertype`: the text is not sent.

With a replacement:

| Removed | Use |
|---|---|
| `Emitter.on()`, `off()`, `once()` | `addListener()`, `removeListener()`, `addListener(listener, { once: true })` |
| `SessionManager.getLocalAudioTrack()`, `getLocalVideoTrack()` | `getLocalMediaStream(session)?.getAudioTracks()[0]`, `getLocalMediaStream(session)?.getVideoTracks()[0]` |
| `SessionManager.getRemoteAudioTrack()`, `getRemoteVideoTrack()` | `getRemoteMediaStream(session)?.getAudioTracks()[0]`, `getRemoteMediaStream(session)?.getVideoTracks()[0]` |
| `SimpleUser.localAudioTrack`, `localVideoTrack` | `localMediaStream?.getAudioTracks()[0]`, `localMediaStream?.getVideoTracks()[0]` |
| `SimpleUser.remoteAudioTrack`, `remoteVideoTrack` | `remoteMediaStream?.getAudioTracks()[0]`, `remoteMediaStream?.getVideoTracks()[0]` |
| `RegistererOptions.instanceId` | `UserAgentOptions.instanceId` together with `RegistererOptions.regId`. `instanceId` alone set `regId` to 1 |
| `UserAgentOptions.reconnectionAttempts`, `reconnectionDelay` | `onDisconnect(error)` of the delegate and `userAgent.reconnect()`, see the example in [docs/api.md](https://github.com/rasonyang/SIP.js/blob/v0.23.0/docs/api.md). The options of the same name of `SessionManager` and `SimpleUser` stay |
| `UserAgentOptions.hackIpInContact` | `viaHost`, which sets the same value. `true` made up an address in `192.0.2.0/24`, now the application gives one |
| `UserAgentOptions.hackAllowUnregisteredOptionTags` | Nothing: `sipExtensionExtraSupported` is enough |
| `PublisherOptions.body` | `publish(content)`. The option had no effect |
| `params` of `InviterOptions`, `MessagerOptions`, `RegistererOptions` and `PublisherOptions` | `from` and `to`. `fromUri` is `from.uri`, `fromDisplayName` is `from.displayName`, `toUri` is `to.uri`, `toDisplayName` is `to.displayName`. `UserAgent.makeURI()` makes a URI from a string, which is no longer taken. `fromTag` has no replacement: the library makes the tag |
| `PublisherOptions.contentType` | `publish(content, { contentType })`, each time |
| The transport options `wsServers`, `maxReconnectionAttempts`, `reconnectionTimeout` | `server`, and as for `reconnectionAttempts`, `reconnectionDelay` |

Without a replacement:

| Removed | Why |
|---|---|
| `InviterOptions.renderbody`, `rendertype` | They put a text into an INVITE without SDP or into the ACK. A text which came that way was never given to the application. To send one in a call there are `session.message()` and `session.info()` |
| `hackViaTcp` in `UserAgentOptions`, and in `UserAgentCoreConfiguration` and `OutgoingRequestMessageOptions` in `sip.js/lib/core` | It wrote `TCP` into the Via header of a WebSocket connection, for which RFC 7118 has `WS` and `WSS` |
| `DTMF` in `sip.js/lib/api/dtmf.js` | Nothing used it. `onCallDTMFReceived` stays |
| `Subscriber._refresh()` | It was internal. `subscribe()` does the same |
| `kind` of the transactions in `sip.js/lib/core` | `instanceof` tells the same |

### Known issues

- [#7](https://github.com/rasonyang/SIP.js/issues/7): after a refused upgrade to video the camera stays on, and every later offer has video again.
- [#8](https://github.com/rasonyang/SIP.js/issues/8): audio is lost when video in the first media section is removed or paused.
- [#10](https://github.com/rasonyang/SIP.js/issues/10): `SessionManager` and the BroadSoft helpers do not know of each other's hold. Resume a call in the way it was held.
- [#23](https://github.com/rasonyang/SIP.js/issues/23): after an incoming call is declined or cancelled, a NOTIFY gets no response until the peer has acknowledged that.
- [#50](https://github.com/rasonyang/SIP.js/issues/50): a `Publisher` throws an error which the application cannot catch when a response does not fit its state, for example the second of two refused ones.

## 0.22.0

The differences from `0.21.2` of [onsip/SIP.js](https://github.com/onsip/SIP.js).

### Added

- `BroadSoft`, a namespace with the access-side extensions of BroadSoft, which FreeSWITCH uses as well. See its [README](https://github.com/rasonyang/SIP.js/blob/v0.22.0/src/api/broadsoft/README.md).
  - Auto-answer: `handleAutoAnswer()` answers a call whose `Call-Info` header has `answer-after`.
  - Remote control: `handleRemoteControlNotification()` answers, resumes or holds a call on a NOTIFY with `Event: talk` or `Event: hold`.
  - `applyTalkAction()` and `applyHoldAction()` do the same without a NOTIFY. They resolve when the re-INVITE has been sent; pass a `requestDelegate` to learn whether the peer accepted it.
- `authorizationJwt` in `UserAgentOptions`: a function which returns the bearer token for the `Authorization` header. It takes precedence over digest authentication.
- `autoStop` in `SimpleUserOptions`, as `SessionManagerOptions` has it. With `false` the user agent is not stopped on `beforeunload`.
- `rollbackDescription()` in the web `SessionDescriptionHandler`.
- A `prepare` script, so the package can also be installed from git.

### Fixed

- After a re-INVITE which was refused with a 4xx, 5xx or 6xx, or could not be sent, the session is as it was before: the audio goes on, the modifiers and options for re-INVITEs are restored, and either side can send the next re-INVITE. Before, every further one failed until the end of the call. This includes `hold()` and `unhold()` of `SessionManager` and `SimpleUser`. ([#3](https://github.com/rasonyang/SIP.js/issues/3))
- `Invitation.accept()` no longer resolves when a CANCEL arrives before the 2xx is sent. ([#1](https://github.com/rasonyang/SIP.js/issues/1))
- A NOTIFY with `Event: talk` or `Event: hold` whose To tag matches no dialog is assigned by its Call-ID and From tag, if exactly one dialog has these. FreeSWITCH sends such a NOTIFY after a hold, and it was refused with a 481.

### Changed

- `Invitation.accept()` and `Invitation.progress()` reject with a `SessionTerminatedError` when a CANCEL wins the race.
- `UserAgentDelegate.onInvite` is not called for an invitation which ended before its automatic provisional response was sent.
- `Session.invite()`:
  - `onReject` of the `requestDelegate` is called once the session is restored, so the next re-INVITE can be sent from there.
  - It rejects with a `RequestPendingError` until then, and while an offer of the peer is being answered or rolled back.
  - With `withoutSdp: true` it rejects where it threw.
- `SessionDelegate.onNotify` is also called for `Event: talk` and `Event: hold` before the session is established. Any other NOTIFY on the early dialog of an incoming call gets no response; before, it was answered with a 200.
- The default `User-Agent` header is `SIP.js/0.22.0`.

If you used the BroadSoft helpers from a commit of this fork, `applyTalkAction()` and `applyHoldAction()` changed as well ([#5](https://github.com/rasonyang/SIP.js/issues/5)):

- They use the `hold` option of the session description handler instead of `holdModifier` and `resumeModifier`. A re-INVITE of the peer during the hold no longer ends the call on resume.
- **They need a handler which supports that option**, as the web one does. With a custom handler which ignores it the call is not held, and no error tells you.
- No media is sent during a hold.

### Known issues

- [#6](https://github.com/rasonyang/SIP.js/issues/6): a 3xx response to a re-INVITE blocks every further re-INVITE of the call.
- [#7](https://github.com/rasonyang/SIP.js/issues/7): after a refused upgrade to video the camera stays on, and every later offer has video again.
- [#8](https://github.com/rasonyang/SIP.js/issues/8): audio is lost when video in the first media section is removed or paused.
- [#10](https://github.com/rasonyang/SIP.js/issues/10): `SessionManager` and the BroadSoft helpers do not know of each other's hold. Resume a call in the way it was held.
