import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyHoldAction, applyTalkAction, holdModifier } from "../../../../lib/api/broadsoft/index.js";
import { Invitation, Inviter, Session, SessionInviteOptions, SessionState } from "../../../../lib/api/index.js";
import { IncomingResponse } from "../../../../lib/core/index.js";
import { TalkAction } from "../../../../lib/extensions/broadsoft/types.js";
import {
  defaultSessionDescriptionHandlerFactory,
  SessionDescriptionHandler,
  SessionManager
} from "../../../../lib/platform/web/index.js";
import { TransportFake } from "../../../support/api/transport-fake.js";
import { connectUserFake, makeUserFake, UserFake } from "../../../support/user-fake.js";
import { fakeMediaStreamFactory, localIceOptions } from "../../../support/platform/web/fake-media.js";

/**
 * After a re-INVITE which was answered with a 3xx the session is as it was before, and only onRedirect is called.
 *
 * Set up like refused-reinvite.spec.ts: two user agents on a fake transport, each with a real RTCPeerConnection.
 * "Me" is the side under test, whose re-INVITEs are redirected on the way: the peer never sees them.
 */
describe("Redirected re-INVITE with the web session description handler", () => {
  const hold: SessionInviteOptions = { sessionDescriptionHandlerModifiers: [holdModifier] };
  const holdByOption = { sessionDescriptionHandlerOptions: { hold: true } } as SessionInviteOptions;
  let alice: UserFake;
  let bob: UserFake;
  let audio: Array<HTMLAudioElement>;

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  /** Has the next INVITE answered with a 302, which the peer never sees. */
  function redirectNext(transport: TransportFake): void {
    const send = transport.send;
    transport.send = (message: string): Promise<void> => {
      if (!message.startsWith("INVITE ")) {
        return send.call(transport, message);
      }
      transport.send = send;
      const headers = ["Via", "From", "To", "Call-ID", "CSeq"].map((name) =>
        (new RegExp(`^${name}: .*$`, "im").exec(message) || [""])[0].trim()
      );
      const contact = "Contact: <sip:elsewhere@example.com>";
      const response = ["SIP/2.0 302 Moved Temporarily", ...headers, contact, "Content-Length: 0", "", ""].join("\r\n");
      setTimeout(() => transport.receive(response), 20);
      return Promise.resolve();
    };
  }

  /** Sends a re-INVITE and resolves with every callback which is called, or "none" if there is none in time. */
  async function reinvite(session: Session, options: SessionInviteOptions = {}): Promise<string> {
    const outcome: Array<string> = [];
    const note =
      (what: string) =>
      (response: IncomingResponse): void => {
        outcome.push(`${what} ${response.message.statusCode}`);
      };
    const requestDelegate = { onAccept: note("accept"), onRedirect: note("redirect"), onReject: note("reject") };
    await session
      .invite({ ...options, requestDelegate })
      .catch((error: Error) => outcome.push(`rejected: ${error.message}`));
    for (let i = 0; i < 40 && !outcome.length; i++) {
      await sleep(50);
    }
    await sleep(50);
    return outcome.join(", ") || "none";
  }

  /** The outcome of a re-INVITE, or "none" if there is none in time. */
  function inTime(outcome: Promise<string>): Promise<string> {
    return Promise.race([outcome, sleep(2000).then(() => "none")]);
  }

  function peerConnection(session: Session): RTCPeerConnection {
    return (session.sessionDescriptionHandler as SessionDescriptionHandler).peerConnection as RTCPeerConnection;
  }

  function lastAnswerDirection(user: UserFake): string | undefined {
    const messages: Array<string> = user.transportSendSpy.mock.calls.map((args) => args[0]);
    const last = messages.filter((m) => /^SIP\/2.0 200/.test(m) && /^CSeq: \d+ INVITE/im.test(m)).pop();
    return /a=(sendrecv|sendonly|recvonly|inactive)/.exec(last || "")?.[1];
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

  async function isHearing(session: Session, timeout = 1500): Promise<boolean> {
    const start = await audioEnergy(session);
    for (const end = Date.now() + timeout; Date.now() < end; await sleep(50)) {
      if ((await audioEnergy(session)) - start > 1e-6) {
        return true;
      }
    }
    return false;
  }

  function play(session: Session): void {
    const element = new Audio();
    element.autoplay = true;
    element.srcObject = (session.sessionDescriptionHandler as SessionDescriptionHandler).remoteMediaStream;
    audio.push(element);
  }

  beforeEach(async () => {
    audio = [];
    const options = {
      sessionDescriptionHandlerFactory: defaultSessionDescriptionHandlerFactory(fakeMediaStreamFactory),
      sessionDescriptionHandlerFactoryOptions: localIceOptions
    };
    alice = await makeUserFake("alice", "example.com", "Alice", options);
    bob = await makeUserFake("bob", "example.com", "Bob", options);
  });

  afterEach(async () => {
    audio.forEach((element) => (element.srcObject = null));
    await alice.userAgent.stop();
    await bob.userAgent.stop();
  });

  for (const role of ["answered", "placed"]) {
    describe(`the side that ${role} the call`, () => {
      let me: Session;
      let peer: Session;
      let mine: UserFake;

      beforeEach(async () => {
        connectUserFake(alice, bob);
        const invited = new Promise<Invitation>((resolve) => (bob.userAgent.delegate = { onInvite: resolve }));
        const inviter = new Inviter(alice.userAgent, bob.uri);
        const established = new Promise<void>((resolve) =>
          inviter.stateChange.addListener((state) => state === SessionState.Established && resolve())
        );
        await inviter.invite();
        const invitation = await invited;
        await invitation.accept();
        await established;
        [me, peer, mine] = role === "placed" ? [inviter, invitation, alice] : [invitation, inviter, bob];
        play(me);
        play(peer);
        expect(await isHearing(me, 3000)).toBe(true);
      });

      for (const [how, options] of [
        ["by modifier", hold],
        ["by option", holdByOption]
      ] as Array<[string, SessionInviteOptions]>) {
        it(`calls onRedirect only, and keeps the audio, after a redirected hold ${how}`, async () => {
          redirectNext(mine.transport);
          expect(await reinvite(me, options)).toBe("redirect 302");
          expect(me.state).toBe(SessionState.Established);
          expect(peerConnection(me).signalingState).toBe("stable");
          await sleep(300);
          expect(await isHearing(me)).toBe(true);
          expect(await isHearing(peer)).toBe(true);
        });

        it(`answers a re-INVITE of the peer sendrecv after a redirected hold ${how}`, async () => {
          redirectNext(mine.transport);
          await reinvite(me, options);
          expect(await reinvite(peer)).toBe("accept 200");
          expect(lastAnswerDirection(mine)).toBe("sendrecv");
        });
      }

      it("sends the next re-INVITE after a redirected one", async () => {
        redirectNext(mine.transport);
        await reinvite(me, hold);
        expect(await reinvite(me, hold)).toBe("accept 200");
      });

      it("goes on after a redirected re-INVITE without SDP", async () => {
        redirectNext(mine.transport);
        expect(await reinvite(me, { ...hold, withoutSdp: true })).toBe("redirect 302");
        expect(await reinvite(peer)).toBe("accept 200");
        expect(lastAnswerDirection(mine)).toBe("sendrecv");
        expect(await reinvite(me, hold)).toBe("accept 200");
      });

      it("sends the next re-INVITE from inside onRedirect", async () => {
        redirectNext(mine.transport);
        const next = new Promise<string>((resolve) => {
          void me.invite({ ...hold, requestDelegate: { onRedirect: () => resolve(reinvite(me, hold)) } });
        });
        expect(await inTime(next)).toBe("accept 200");
      });

      it("calls onRedirect and logs no error if the call was ended before the redirect", async () => {
        const error = vi.spyOn(me["logger"], "error");
        redirectNext(mine.transport);
        const outcome = new Promise<string>((resolve) => {
          void me.invite({ ...hold, requestDelegate: { onRedirect: () => resolve("redirect") } }).then(() => me.bye());
        });
        expect(await inTime(outcome)).toBe("redirect");
        expect(me.state).toBe(SessionState.Terminated);
        expect(error.mock.calls).toStrictEqual([]);
      });

      it("reports the redirect to the delegate given to applyHoldAction() and applyTalkAction()", async () => {
        const outcome = (action: (delegate: SessionInviteOptions["requestDelegate"]) => Promise<void>) =>
          inTime(
            new Promise<string>((resolve) => {
              void action({
                onAccept: () => resolve("accept"),
                onRedirect: () => resolve("redirect"),
                onReject: () => resolve("reject")
              });
            })
          );
        redirectNext(mine.transport);
        expect(await outcome((delegate) => applyHoldAction(me, delegate))).toBe("redirect");
        expect(await outcome((delegate) => applyHoldAction(me, delegate))).toBe("accept");
        redirectNext(mine.transport);
        expect(await outcome((delegate) => applyTalkAction(me, TalkAction.Talk, delegate))).toBe("redirect");
        expect(await outcome((delegate) => applyTalkAction(me, TalkAction.Talk, delegate))).toBe("accept");
      });
    });
  }

  it("SessionManager.hold() and unhold() end as after a refusal, and can be repeated", async () => {
    const manager = new SessionManager("wss://example.com", {
      aor: "sip:carol@example.com",
      userAgentOptions: {
        transportConstructor: TransportFake,
        sessionDescriptionHandlerFactory: defaultSessionDescriptionHandlerFactory(fakeMediaStreamFactory),
        sessionDescriptionHandlerFactoryOptions: localIceOptions
      }
    });
    const onCallHold = vi.fn();
    manager.delegate = { onCallHold };
    await manager.connect();
    const carol = manager.userAgent.transport as TransportFake;
    connectUserFake({ ...alice, transport: carol }, bob);
    const invited = new Promise<Invitation>((resolve) => (bob.userAgent.delegate = { onInvite: resolve }));
    const session = await manager.call("sip:bob@example.com");
    await (await invited).accept();
    await sleep(500);

    const expectHeld = async (action: Promise<void>, held: boolean): Promise<void> => {
      onCallHold.mockClear();
      await action;
      await sleep(500);
      expect(onCallHold.mock.calls).toStrictEqual([[session, held]]);
      expect(manager.isHeld(session)).toBe(held);
      const pc = peerConnection(session);
      expect(pc.getSenders().map((sender) => sender.track?.enabled)).toStrictEqual([!held]);
      expect(pc.getReceivers().map((receiver) => receiver.track.enabled)).toStrictEqual([!held]);
    };
    redirectNext(carol);
    await expectHeld(manager.hold(session), false);
    await expectHeld(manager.hold(session), true);
    redirectNext(carol);
    await expectHeld(manager.unhold(session), true);
    await expectHeld(manager.unhold(session), false);
    await manager.disconnect();
  });
});
