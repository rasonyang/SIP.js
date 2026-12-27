import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { applyHoldAction, applyTalkAction, resumeModifier } from "../../../../lib/api/broadsoft/index.js";
import {
  Invitation,
  Inviter,
  Session,
  SessionInviteOptions,
  SessionState,
  UserAgentOptions
} from "../../../../lib/api/index.js";
import { IncomingResponse } from "../../../../lib/core/index.js";
import { TalkAction } from "../../../../lib/extensions/broadsoft/types.js";
import {
  defaultSessionDescriptionHandlerFactory,
  SessionDescriptionHandler,
  SessionManager,
  SessionManagerDelegate
} from "../../../../lib/platform/web/index.js";
import { TransportFake } from "../../../support/api/transport-fake.js";
import { makeMockSessionDescriptionHandlerFactory } from "../../../support/session-description-handler-mock.js";
import { connectUserFake, makeUserFake, UserFake } from "../../../support/user-fake.js";
import { fakeMediaStreamFactory, localIceOptions } from "../../../support/platform/web/fake-media.js";

/** "Me" is a session of a SessionManager, the peer is a plain user agent. Both have a real RTCPeerConnection. */
describe("SessionManager and a hold which it did not start", () => {
  const byOption = (hold: boolean): SessionInviteOptions =>
    ({ sessionDescriptionHandlerOptions: { hold } }) as SessionInviteOptions;
  const webOptions = {
    sessionDescriptionHandlerFactory: defaultSessionDescriptionHandlerFactory(fakeMediaStreamFactory),
    sessionDescriptionHandlerFactoryOptions: localIceOptions
  };

  let bob: UserFake;
  let manager: SessionManager;
  let delegate: SessionManagerDelegate;
  let transport: TransportFake;
  let sent: Mock;
  let onCallHold: Mock;
  let me: Session;
  let peer: Session;
  let audio: Array<HTMLAudioElement>;

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  function peerConnection(session: Session): RTCPeerConnection {
    return (session.sessionDescriptionHandler as SessionDescriptionHandler).peerConnection as RTCPeerConnection;
  }

  function outcome(send: (delegate: SessionInviteOptions["requestDelegate"]) => Promise<unknown>): Promise<string> {
    return new Promise((resolve) => {
      const note =
        (what: string) =>
        (response: IncomingResponse): void =>
          resolve(`${what} ${response.message.statusCode}`);
      send({ onAccept: note("accepted"), onRedirect: note("redirected"), onReject: note("refused") }).catch(
        (error: Error) => resolve(`rejected: ${error.message}`)
      );
    });
  }
  const reinvite = (session: Session, options: SessionInviteOptions = {}): Promise<string> =>
    outcome((requestDelegate) => session.invite({ ...options, requestDelegate }));
  const holdAction = (): Promise<string> => outcome((delegate) => applyHoldAction(me, delegate));
  const talkAction = (): Promise<string> => outcome((delegate) => applyTalkAction(me, TalkAction.Talk, delegate));

  const invites = (): number => sent.mock.calls.filter(([message]) => message.startsWith("INVITE ")).length;
  const reported = (): Array<boolean> => onCallHold.mock.calls.map(([, held]) => held);

  /** hold() or unhold() of the manager. Resolves when its re-INVITE, if it sends one, is over. */
  async function managed(action: "hold" | "unhold"): Promise<number> {
    const before = invites();
    await manager[action](me);
    await sleep(400);
    return invites() - before;
  }

  /** Refuses or redirects the next re-INVITE of mine, which the peer never sees. */
  function answerNext(status: string): void {
    const send = transport.send;
    transport.send = (message: string): Promise<void> => {
      if (!message.startsWith("INVITE ")) {
        return send.call(transport, message);
      }
      transport.send = send;
      const headers = ["Via", "From", "To", "Call-ID", "CSeq"].map((name) =>
        (new RegExp(`^${name}: .*$`, "im").exec(message) || [""])[0].trim()
      );
      const response = [`SIP/2.0 ${status}`, ...headers, "Content-Length: 0", "", ""].join("\r\n");
      setTimeout(() => transport.receive(response), 20);
      return Promise.resolve();
    };
  }

  async function audioEnergy(session: Session): Promise<number> {
    let energy = 0;
    (await peerConnection(session).getStats()).forEach((report) => {
      if (report.type === "inbound-rtp" && report.kind === "audio") {
        energy = report.totalAudioEnergy;
      }
    });
    return energy;
  }
  async function isHearing(session: Session, timeout = 2500): Promise<boolean> {
    const start = await audioEnergy(session);
    for (const end = Date.now() + timeout; Date.now() < end; await sleep(50)) {
      if ((await audioEnergy(session)) - start > 1e-6) {
        return true;
      }
    }
    return false;
  }
  /** What has been sent is heard for up to half a second more. */
  const playedOut = (): Promise<void> => sleep(800);

  function play(session: Session): void {
    const element = new Audio();
    element.autoplay = true;
    element.srcObject = (session.sessionDescriptionHandler as SessionDescriptionHandler).remoteMediaStream;
    audio.push(element);
  }

  const tracks = (): Array<boolean | undefined> => [
    ...peerConnection(me)
      .getSenders()
      .map((sender) => sender.track?.enabled),
    ...peerConnection(me)
      .getReceivers()
      .map((receiver) => receiver.track.enabled)
  ];
  function expectHeld(): void {
    expect(manager.isHeld(me)).toBe(true);
    expect(tracks()).toStrictEqual([false, false]);
  }
  async function expectResumed(): Promise<void> {
    expect(await isHearing(me), "I hear the peer").toBe(true);
    expect(await isHearing(peer), "the peer hears me").toBe(true);
    expect(manager.isHeld(me)).toBe(false);
    expect(tracks()).toStrictEqual([true, true]);
  }

  async function connect(options: UserAgentOptions): Promise<void> {
    manager = new SessionManager("wss://example.com", {
      aor: "sip:carol@example.com",
      userAgentOptions: { transportConstructor: TransportFake, ...options }
    });
    onCallHold = vi.fn();
    delegate = { onCallHold, onCallReceived: (session) => void manager.answer(session) };
    manager.delegate = delegate;
    await manager.connect();
    transport = manager.userAgent.transport as TransportFake;
    sent = vi.spyOn(transport, "send") as unknown as Mock;
    connectUserFake({ ...bob, transport }, bob);
  }

  /** Establishes a call with audio in both directions, which the side of the SessionManager answers or places. */
  async function callWithAudio(role: string): Promise<void> {
    bob = await makeUserFake("bob", "example.com", "Bob", webOptions);
    await connect(webOptions);
    await call(role);
    play(me);
    play(peer);
    expect(await isHearing(me)).toBe(true);
  }

  async function call(role: string): Promise<void> {
    if (role === "placed") {
      const invited = new Promise<Invitation>((resolve) => (bob.userAgent.delegate = { onInvite: resolve }));
      me = await manager.call("sip:bob@example.com");
      const invitation = await invited;
      await invitation.accept();
      peer = invitation;
    } else {
      const created = new Promise<Session>((resolve) => (delegate.onCallCreated = resolve));
      const inviter = new Inviter(bob.userAgent, manager.userAgent.configuration.uri);
      await inviter.invite();
      me = await created;
      peer = inviter;
    }
    while (me.state !== SessionState.Established || peer.state !== SessionState.Established) {
      await sleep(10);
    }
  }

  beforeEach(() => {
    audio = [];
  });
  afterEach(async () => {
    audio.forEach((element) => (element.srcObject = null));
    await manager.disconnect();
    await bob.userAgent.stop();
  });

  for (const role of ["answered", "placed"]) {
    describe(`the side that ${role} the call`, () => {
      beforeEach(() => callWithAudio(role));

      it("hold() of the manager, resumed with a talk", async () => {
        expect(await managed("hold")).toBe(1);
        expectHeld();
        expect(await talkAction()).toBe("accepted 200");
        await expectResumed();
        expect(reported()).toStrictEqual([true, false]);
      });

      it("hold() of the manager, resumed with a talk, can be held by the manager again", async () => {
        await managed("hold");
        await talkAction();
        expect(await managed("hold")).toBe(1);
        expectHeld();
        expect(await managed("unhold")).toBe(1);
        await expectResumed();
        expect(reported()).toStrictEqual([true, false, true, false]);
      });

      it("a hold of the helper, resumed with unhold() of the manager", async () => {
        expect(await holdAction()).toBe("accepted 200");
        await sleep(50);
        expectHeld();
        expect(reported()).toStrictEqual([true]);
        await playedOut();
        expect(await isHearing(peer, 1000)).toBe(false);
        expect(await managed("unhold")).toBe(1);
        await expectResumed();
        expect(reported()).toStrictEqual([true, false]);
      });

      it("a hold of the helper, resumed with a talk, is reported once for each change", async () => {
        await holdAction();
        await holdAction();
        await talkAction();
        await talkAction();
        await sleep(50);
        expect(reported()).toStrictEqual([true, false]);
        await expectResumed();
      });

      for (const [name, hold, resume] of [
        ["hold(), talk", () => managed("hold"), talkAction],
        ["helper hold, unhold()", holdAction, () => managed("unhold")]
      ] as Array<[string, () => Promise<unknown>, () => Promise<unknown>]>) {
        for (const when of ["before", "during"]) {
          it(`${name}: a mute ${when} the hold survives`, async () => {
            if (when === "before") {
              manager.mute(me);
            }
            await hold();
            if (when === "during") {
              manager.mute(me);
            }
            await resume();
            expect(await isHearing(me), "I hear the peer").toBe(true);
            await playedOut();
            expect(await isHearing(peer, 1000), "the peer hears me").toBe(false);
            expect([manager.isMuted(me), manager.isHeld(me)]).toStrictEqual([true, false]);
            manager.unmute(me);
            await expectResumed();
          });
        }

        it(`${name}: an unmute during the hold sends nothing until the call is resumed`, async () => {
          manager.mute(me);
          await hold();
          await sleep(50);
          manager.unmute(me);
          expect(tracks()).toStrictEqual([false, false]);
          await resume();
          await expectResumed();
        });
      }
    });
  }

  describe("other cases, on the side that answered the call", () => {
    beforeEach(() => callWithAudio("answered"));

    for (const status of ["488 Not Acceptable Here", "302 Moved Temporarily"]) {
      it(`control: a hold of the helper which gets a ${status} changes and reports nothing`, async () => {
        answerNext(status);
        expect(await holdAction()).toMatch(/refused 488|redirected 302/);
        await sleep(300);
        await expectResumed();
        expect(reported()).toStrictEqual([]);
      });

      it(`control: a talk which gets a ${status} leaves the call held by the manager`, async () => {
        await managed("hold");
        answerNext(status);
        expect(await talkAction()).toMatch(/refused 488|redirected 302/);
        await sleep(300);
        expectHeld();
        expect(reported()).toStrictEqual([true]);
      });

      it(`a call held by the manager is resumed by the talk after one which got a ${status}`, async () => {
        await managed("hold");
        answerNext(status);
        await talkAction();
        expect(await talkAction()).toBe("accepted 200");
        await expectResumed();
        expect(reported()).toStrictEqual([true, false]);
      });

      it(`control: hold() of the manager which gets a ${status} is reported once`, async () => {
        answerNext(status);
        await managed("hold");
        await expectResumed();
        expect(reported()).toStrictEqual([false]);
      });
    }

    // An offer with a new media section cannot be replaced, so the undo passes through "stable" more than once.
    it("control: hold() of the manager which is refused is reported once, also if the offer had a new media section", async () => {
      me.sessionDescriptionHandlerOptionsReInvite = { dataChannel: true } as object;
      answerNext("488 Not Acceptable Here");
      await managed("hold");
      await sleep(300);
      expect(reported()).toStrictEqual([false]);
      expect(manager.isHeld(me)).toBe(false);
      expect(tracks()).toStrictEqual([true, true]);
    });

    it("unhold() from inside onCallHold is sent, as it is after hold() of the manager", async () => {
      for (const hold of [() => managed("hold"), holdAction]) {
        const resumed = new Promise<string>((resolve) => {
          onCallHold.mockImplementationOnce(() =>
            manager.unhold(me).then(
              () => resolve("sent"),
              (error: Error) => resolve(error.message)
            )
          );
        });
        await hold();
        expect(await Promise.race([resumed, sleep(1000).then(() => "onCallHold not called")])).toBe("sent");
        await sleep(400);
        await expectResumed();
      }
    });

    it("isHeld() is right by the time the helper calls onAccept", async () => {
      const held: Array<boolean> = [];
      const note = (): unknown => held.push(manager.isHeld(me));
      await applyHoldAction(me, { onAccept: note });
      await sleep(400);
      await applyTalkAction(me, TalkAction.Talk, { onAccept: note });
      await sleep(400);
      expect(held).toStrictEqual([true, false]);
    });

    it("control: a hold of the peer is not ours, and is not reported", async () => {
      expect(await reinvite(peer, byOption(true))).toBe("accepted 200");
      await sleep(50);
      expect(peerConnection(me).getTransceivers()[0].currentDirection).toBe("recvonly");
      expect(manager.isHeld(me)).toBe(false);
      expect(await reinvite(peer, byOption(false))).toBe("accepted 200");
      await expectResumed();
      expect(reported()).toStrictEqual([]);
    });

    it("both sides hold, and the peer resumes first", async () => {
      await reinvite(peer, byOption(true));
      await holdAction();
      await sleep(50);
      expect(peerConnection(me).getTransceivers()[0].currentDirection).toBe("inactive");
      expectHeld();
      await reinvite(peer, byOption(false));
      await sleep(50);
      expectHeld();
      expect(await managed("unhold")).toBe(1);
      await expectResumed();
      expect(reported()).toStrictEqual([true, false]);
    });

    it("both sides hold, and I resume first: the call is not held by me any more", async () => {
      await managed("hold");
      await reinvite(peer, byOption(true));
      await talkAction();
      await sleep(50);
      expect(peerConnection(me).getTransceivers()[0].currentDirection).toBe("recvonly");
      expect(manager.isHeld(me)).toBe(false);
      await reinvite(peer, byOption(false));
      await expectResumed();
      expect(reported()).toStrictEqual([true, false]);
    });

    it("a hold and a resume with Session.invite() of the application", async () => {
      await reinvite(me, byOption(true));
      await sleep(50);
      expectHeld();
      await reinvite(me, byOption(false));
      await expectResumed();
      expect(reported()).toStrictEqual([true, false]);
    });

    it("hold() of the manager, resumed by a re-INVITE without the option", async () => {
      await managed("hold");
      await reinvite(me, { sessionDescriptionHandlerOptions: { offerOptions: { iceRestart: true } } as object });
      await expectResumed();
      expect(reported()).toStrictEqual([true, false]);
    });

    it("control: hold() of the manager stays in force if a re-INVITE merges the options", async () => {
      await managed("hold");
      const sessionDescriptionHandlerOptions = {
        ...me.sessionDescriptionHandlerOptionsReInvite,
        offerOptions: { iceRestart: true }
      };
      await reinvite(me, { sessionDescriptionHandlerOptions });
      await sleep(50);
      expectHeld();
      expect(reported()).toStrictEqual([true]);
    });

    it("control: a hold of the helper, resumed with resumeModifier", async () => {
      await holdAction();
      expect(await reinvite(me, { sessionDescriptionHandlerModifiers: [resumeModifier] })).toBe("accepted 200");
      await expectResumed();
    });

    it("control: a session which is no longer managed is left alone", async () => {
      await holdAction();
      await sleep(50);
      onCallHold.mockClear();
      await manager.hangup(me);
      await sleep(300);
      expect(me.state).toBe(SessionState.Terminated);
      expect(onCallHold).not.toHaveBeenCalled();
    });

    it("a hold is not reported any more if the call ends before that", async () => {
      const events: Array<string> = [];
      delegate.onCallHangup = (): unknown => events.push("hangup");
      onCallHold.mockImplementation(() => events.push("hold"));
      const connection = peerConnection(me);
      connection.addEventListener("signalingstatechange", () => {
        if (connection.signalingState === "stable") {
          expect(manager.isHeld(me)).toBe(true);
          void manager.hangup(me);
        }
      });
      await applyHoldAction(me);
      await sleep(400);
      expect(events).toStrictEqual(["hangup"]);
    });
  });

  it("control: a call with a session description handler of the application's own is established", async () => {
    const mock = { sessionDescriptionHandlerFactory: makeMockSessionDescriptionHandlerFactory("mock", 0) };
    bob = await makeUserFake("bob", "example.com", "Bob", mock);
    await connect(mock);
    const onCallAnswered = vi.fn();
    delegate.onCallAnswered = onCallAnswered;
    await call("placed");
    await sleep(50);
    expect(onCallAnswered).toHaveBeenCalledTimes(1);
    expect(manager.isHeld(me)).toBe(false);
  });
});
