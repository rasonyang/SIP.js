import { applyHoldAction, applyTalkAction, holdModifier, resumeModifier } from "../../../../lib/api/broadsoft/index.js";
import { TalkAction } from "../../../../lib/extensions/broadsoft/types.js";
import {
  Invitation,
  Inviter,
  Session,
  SessionDescriptionHandlerModifier,
  SessionInviteOptions,
  SessionState
} from "../../../../lib/api/index.js";
import { IncomingResponse } from "../../../../lib/core/index.js";
import {
  defaultSessionDescriptionHandlerFactory,
  holdModifier as webHoldModifier,
  SessionDescriptionHandler
} from "../../../../lib/platform/web/index.js";
import { connectUserFake, makeUserFake, UserFake } from "../../../support/api/user-fake.js";
import { fakeMediaStreamFactory, localIceOptions } from "../../../support/platform/web/fake-media.js";

/**
 * A call held with applyHoldAction() and resumed with applyTalkAction() goes on, whatever re-INVITE the peer sends
 * during the hold or after it, and each re-INVITE of the peer gets an answer that fits its offer.
 *
 * Two user agents on a fake transport, each with the web session description handler and so with a real
 * RTCPeerConnection. "Me" is the side under test, which holds and resumes.
 */
describe("BroadSoft hold and talk with the web session description handler", () => {
  type Direction = "sendrecv" | "sendonly" | "recvonly" | "inactive";

  const holdByOption = { sessionDescriptionHandlerOptions: { hold: true } } as SessionInviteOptions;
  const resumeByOption = { sessionDescriptionHandlerOptions: { hold: false } } as SessionInviteOptions;

  let alice: UserFake;
  let bob: UserFake;
  let audio: Array<HTMLAudioElement>;

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  function peerConnection(session: Session): RTCPeerConnection {
    return (session.sessionDescriptionHandler as SessionDescriptionHandler).peerConnection as RTCPeerConnection;
  }

  /** Resolves with the outcome of the re-INVITE which is sent with the delegate. */
  function outcome(
    send: (requestDelegate: SessionInviteOptions["requestDelegate"]) => Promise<unknown>
  ): Promise<string> {
    return new Promise((resolve) => {
      send({
        onAccept: (): void => resolve("accepted"),
        onReject: (response: IncomingResponse): void => resolve(`refused ${response.message.statusCode}`)
      }).catch((error: Error) => resolve(`rejected: ${error.message}`));
    });
  }

  function reinvite(session: Session, options: SessionInviteOptions = {}): Promise<string> {
    return outcome((requestDelegate) => session.invite({ ...options, requestDelegate }));
  }

  /** The directions of all media sections in the last message sent whose first line matches. */
  function lastSent(user: UserFake, firstLine: RegExp): string {
    const messages: Array<string> = user.transportSendSpy.calls.allArgs().map((args) => args[0]);
    const last = messages.filter((message) => firstLine.test(message) && /^CSeq: \d+ INVITE/im.test(message)).pop();
    return ((last || "").match(/a=(sendrecv|sendonly|recvonly|inactive)(?=\r\n)/g) || []).join(" ").replace(/a=/g, "");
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

  /** True as soon as audio is received and played, false if there is none in time. */
  async function isHearing(session: Session, timeout = 3000): Promise<boolean> {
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

  /** Alice calls Bob. */
  async function establishCall(): Promise<{ inviter: Inviter; invitation: Invitation }> {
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
    return { inviter, invitation };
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
      let theirs: UserFake;

      /** Each of these resolves with the outcome of the re-INVITE and the directions it offered. */
      async function offer(sent: Promise<string>): Promise<string> {
        const result = await sent;
        return `${result} ${lastSent(mine, /^INVITE /)}`;
      }
      const hold = (): Promise<string> => offer(outcome((delegate) => applyHoldAction(me, delegate)));
      const talk = (): Promise<string> => offer(outcome((delegate) => applyTalkAction(me, TalkAction.Talk, delegate)));

      /** The peer sends a re-INVITE which offers the direction. Resolves with its outcome and the directions of our answer. */
      async function peerOffers(direction: Direction): Promise<string> {
        peerConnection(peer)
          .getTransceivers()
          .forEach((transceiver) => (transceiver.direction = direction));
        const holds = direction === "sendonly" || direction === "inactive";
        const result = await reinvite(peer, holds ? holdByOption : resumeByOption);
        expect(new Set(lastSent(theirs, /^INVITE /).split(" "))).toEqual(new Set([direction]));
        return `${result} ${lastSent(mine, /^SIP\/2.0 200/)}`;
      }

      /** Has the peer refuse the next re-INVITE. */
      function peerRefusesNext(): void {
        const pc = peerConnection(peer);
        const createAnswer = pc.createAnswer;
        pc.createAnswer = (): Promise<never> => {
          pc.createAnswer = createAnswer;
          return Promise.reject(new Error("No answer."));
        };
      }

      function expectCallGoesOn(): void {
        expect([me.state, peer.state]).toEqual([SessionState.Established, SessionState.Established]);
        for (const { transportSendSpy } of [mine, theirs]) {
          const byes = transportSendSpy.calls.allArgs().filter(([message]) => message.startsWith("BYE "));
          expect(byes).toEqual([]);
        }
      }

      async function expectAudioInBothDirections(): Promise<void> {
        expectCallGoesOn();
        expect(peerConnection(me).getTransceivers()[0].currentDirection).toBe("sendrecv");
        expect(await isHearing(me))
          .withContext("I hear the peer")
          .toBe(true);
        expect(await isHearing(peer))
          .withContext("the peer hears me")
          .toBe(true);
      }

      beforeEach(async () => {
        const { inviter, invitation } = await establishCall();
        [me, peer, mine, theirs] =
          role === "placed" ? [inviter, invitation, alice, bob] : [invitation, inviter, bob, alice];
        play(me);
        play(peer);
      });

      for (const direction of ["recvonly", "sendrecv"] as Array<Direction>) {
        it(`resumes after the peer offered ${direction} during the hold`, async () => {
          expect(await hold()).toBe("accepted sendonly");
          expect(await peerOffers(direction)).toBe("accepted sendonly");
          expect(peerConnection(me).getTransceivers()[0].currentDirection).toBe("sendonly");
          expect(await talk()).toBe("accepted sendrecv");
          await expectAudioInBothDirections();
        });
      }

      // The peer holds as well, so there is audio in both directions only when it has resumed too.
      for (const direction of ["sendonly", "inactive"] as Array<Direction>) {
        it(`goes on after the peer offered ${direction} during the hold`, async () => {
          expect(await hold()).toBe("accepted sendonly");
          expect(await peerOffers(direction)).toBe("accepted inactive");
          expect(await talk()).toBe("accepted recvonly");
          expectCallGoesOn();
          expect(await peerOffers("sendrecv")).toBe("accepted sendrecv");
          await expectAudioInBothDirections();
        });
      }

      it("control: resumes after a re-INVITE of the peer without SDP during the hold", async () => {
        expect(await hold()).toBe("accepted sendonly");
        expect(await reinvite(peer, { withoutSdp: true })).toBe("accepted");
        expect(lastSent(mine, /^SIP\/2.0 200/)).toBe("sendonly");
        // The answer of the peer is in its ACK.
        while (peerConnection(me).signalingState !== "stable") {
          await sleep(10);
        }
        expect(await talk()).toBe("accepted sendrecv");
        await expectAudioInBothDirections();
      });

      for (const [direction, answer] of [
        ["sendonly", "recvonly"],
        ["inactive", "inactive"]
      ] as Array<[Direction, Direction]>) {
        it(`answers ${answer} when the peer offers ${direction} after a hold and a talk`, async () => {
          await hold();
          await talk();
          expect(await peerOffers(direction)).toBe(`accepted ${answer}`);
          expectCallGoesOn();
          expect(await peerOffers("sendrecv")).toBe("accepted sendrecv");
          await expectAudioInBothDirections();
        });
      }

      it("resumes when both sides held and the peer resumed first", async () => {
        expect(await peerOffers("sendonly")).toBe("accepted recvonly");
        expect(await hold()).toBe("accepted inactive");
        expect(await peerOffers("sendrecv")).toBe("accepted sendonly");
        await playedOut();
        expect(await isHearing(peer, 1500)).toBe(false);
        expect(await talk()).toBe("accepted sendrecv");
        await expectAudioInBothDirections();
      });

      it("control: can hold and talk repeatedly", async () => {
        const warn = spyOn(console, "warn").and.callThrough();
        expect(await hold()).toBe("accepted sendonly");
        expect(await hold()).toBe("accepted sendonly");
        expect(await talk()).toBe("accepted sendrecv");
        expect(await talk()).toBe("accepted sendrecv");
        expect(await hold()).toBe("accepted sendonly");
        expect(await talk()).toBe("accepted sendrecv");
        await expectAudioInBothDirections();
        expect(warn.calls.allArgs().filter(([message]) => /sending/.test(message))).toEqual([]);
      });

      it("can be mixed with the hold option", async () => {
        expect(await offer(reinvite(me, holdByOption))).toBe("accepted sendonly");
        expect(await talk()).toBe("accepted sendrecv");
        expect(await hold()).toBe("accepted sendonly");
        expect(await offer(reinvite(me, resumeByOption))).toBe("accepted sendrecv");
        await expectAudioInBothDirections();
      });

      for (const [name, modifier] of [
        ["holdModifier", holdModifier],
        ["the holdModifier of the web platform", webHoldModifier]
      ] as Array<[string, SessionDescriptionHandlerModifier]>) {
        it(`control: a talk resumes a call which the application held with ${name}`, async () => {
          const holdByModifier = { sessionDescriptionHandlerModifiers: [modifier] };
          expect(await offer(reinvite(me, holdByModifier))).toBe("accepted sendonly");
          expect(await talk()).toBe("accepted sendrecv");
          expect(await peerOffers("sendrecv")).toBe("accepted sendrecv");
          await expectAudioInBothDirections();
        });
      }

      it("control: the application can resume a held call with resumeModifier", async () => {
        const resumeByModifier = { sessionDescriptionHandlerModifiers: [resumeModifier] };
        expect(await hold()).toBe("accepted sendonly");
        expect(await offer(reinvite(me, resumeByModifier))).toBe("accepted sendrecv");
        await expectAudioInBothDirections();
        expect(await peerOffers("sendrecv")).toBe("accepted sendrecv");
        await expectAudioInBothDirections();
      });

      it("sends no audio during the hold, also after a re-INVITE of the peer", async () => {
        expect(await isHearing(peer)).toBe(true);
        expect(await hold()).toBe("accepted sendonly");
        await playedOut();
        expect(await isHearing(peer, 1500)).toBe(false);
        expect(await peerOffers("sendrecv")).toBe("accepted sendonly");
        await playedOut();
        expect(await isHearing(peer, 1500)).toBe(false);
        expect(await talk()).toBe("accepted sendrecv");
        await expectAudioInBothDirections();
      });

      it("control: stays muted after the talk if the user muted during the hold", async () => {
        await hold();
        peerConnection(me)
          .getSenders()
          .forEach((sender) => sender.track && (sender.track.enabled = false));
        expect(await talk()).toBe("accepted sendrecv");
        await playedOut();
        expect(await isHearing(peer, 1500)).toBe(false);
        expect(await isHearing(me)).toBe(true);
      });

      it("control: keeps the audio when the hold is refused", async () => {
        peerRefusesNext();
        expect(await hold()).toBe("refused 488 sendonly");
        await playedOut();
        await expectAudioInBothDirections();
      });

      it("control: sends no audio when the talk is refused, until the next one is accepted", async () => {
        await hold();
        peerRefusesNext();
        expect(await talk()).toBe("refused 488 sendrecv");
        await playedOut();
        expect(await isHearing(peer, 1500)).toBe(false);
        expect(await talk()).toBe("accepted sendrecv");
        await expectAudioInBothDirections();
      });

      it("control: stays held by a re-INVITE whose options are merged with those for re-INVITEs", async () => {
        await hold();
        const iceRestart = { offerOptions: { iceRestart: true } };
        const merged = { ...me.sessionDescriptionHandlerOptionsReInvite, ...iceRestart };
        expect(await offer(reinvite(me, { sessionDescriptionHandlerOptions: merged }))).toBe("accepted sendonly");
        expect(await talk()).toBe("accepted sendrecv");
        await expectAudioInBothDirections();
      });

      it("resumes audio and video after the peer offered sendrecv during the hold", async () => {
        const video = { sessionDescriptionHandlerOptions: { constraints: { audio: true, video: true } } };
        expect(await offer(reinvite(me, video))).toBe("accepted sendrecv sendrecv");
        expect(await hold()).toBe("accepted sendonly sendonly");
        expect(await peerOffers("sendrecv")).toBe("accepted sendonly sendonly");
        expect(await talk()).toBe("accepted sendrecv sendrecv");
        await expectAudioInBothDirections();
      });
    });
  }
});
