import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { applyHoldAction, applyTalkAction, holdModifier, resumeModifier } from "../../../../lib/api/broadsoft/index.js";
import { Invitation, Inviter, Session, SessionInviteOptions, SessionState } from "../../../../lib/api/index.js";
import { TalkAction } from "../../../../lib/extensions/broadsoft/types.js";
import { IncomingResponse, Logger } from "../../../../lib/core/index.js";
import {
  defaultSessionDescriptionHandlerFactory,
  SessionDescriptionHandler,
  SessionManager
} from "../../../../lib/platform/web/index.js";
import { TransportFake } from "../../../support/api/transport-fake.js";
import { connectUserFake, makeUserFake, UserFake } from "../../../support/user-fake.js";
import { fakeMedia, fakeMediaStreamFactory, localIceOptions } from "../../../support/platform/web/fake-media.js";

/**
 * After a refused re-INVITE the session is as it was before.
 *
 * Two user agents on a fake transport, each with the web session description handler and so with a real
 * RTCPeerConnection. Both ends run this library. "Me" is the side under test, whose re-INVITEs are refused
 * on the way: the peer never sees them.
 */
describe("Refused re-INVITE with the web session description handler", () => {
  const hold: SessionInviteOptions = { sessionDescriptionHandlerModifiers: [holdModifier] };
  const resume: SessionInviteOptions = { sessionDescriptionHandlerModifiers: [resumeModifier] };
  const holdByOption = { sessionDescriptionHandlerOptions: { hold: true } } as SessionInviteOptions;
  const resumeByOption = { sessionDescriptionHandlerOptions: { hold: false } } as SessionInviteOptions;
  const ongoing = "rejected: There is an ongoing re-INVITE server transaction.";

  let alice: UserFake;
  let bob: UserFake;
  let audio: Array<HTMLAudioElement>;

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  /** Passes each message sent through a filter, which drops it by returning undefined. Returns a function to undo it. */
  function filterSent(transport: TransportFake, filter: (message: string) => string | undefined): () => void {
    const send = transport.send;
    transport.send = (message: string): Promise<void> => {
      const filtered = filter(message);
      return filtered === undefined ? Promise.resolve() : send.call(transport, filtered);
    };
    return () => (transport.send = send);
  }

  /** The response which refuses an INVITE. */
  function refusal(invite: string, statusCode: number): string {
    const headers = ["Via", "From", "To", "Call-ID", "CSeq"].map((name) =>
      (new RegExp(`^${name}: .*$`, "im").exec(invite) || [""])[0].trim()
    );
    const contact = statusCode < 400 ? ["Contact: <sip:elsewhere@example.com>"] : [];
    return [`SIP/2.0 ${statusCode} Refused`, ...headers, ...contact, "Content-Length: 0", "", ""].join("\r\n");
  }

  /** Has each INVITE refused which matches, as a peer without video does. Returns a function to stop it. */
  function refuse(transport: TransportFake, statusCode: number, matches = /^m=video [1-9]/m): () => void {
    return filterSent(transport, (message) => {
      if (!message.startsWith("INVITE ") || !matches.test(message)) {
        return message;
      }
      setTimeout(() => transport.receive(refusal(message, statusCode)), 20);
      return undefined;
    });
  }

  /** Has the next INVITE refused. */
  function refuseNext(transport: TransportFake, statusCode: number, inSameTick?: () => void): void {
    const restore = filterSent(transport, (message) => {
      if (!message.startsWith("INVITE ")) {
        return message;
      }
      restore();
      const response = refusal(message, statusCode);
      setTimeout(() => {
        transport.receive(response);
        inSameTick && inSameTick();
      }, 20);
      return undefined;
    });
  }

  /** Holds the next ACK back. Returns a function to deliver it. */
  function holdBackAck(from: TransportFake, to: TransportFake): () => void {
    let ack = "";
    const restore = filterSent(from, (message) => {
      if (!message.startsWith("ACK ")) {
        return message;
      }
      ack = message;
      return undefined;
    });
    return () => {
      expect(ack).not.toBe("");
      restore();
      to.receive(ack);
    };
  }

  /** Sends a re-INVITE and resolves with its outcome. */
  function reinvite(session: Session, options: SessionInviteOptions = {}): Promise<string> {
    return new Promise((resolve) => {
      const requestDelegate = {
        onAccept: (): void => resolve("accepted"),
        onRedirect: (response: IncomingResponse): void => resolve(`refused ${response.message.statusCode}`),
        onReject: (response: IncomingResponse): void => resolve(`refused ${response.message.statusCode}`)
      };
      session.invite({ ...options, requestDelegate }).catch((error: Error) => resolve(`rejected: ${error.message}`));
    });
  }

  function peerConnection(session: Session): RTCPeerConnection {
    return (session.sessionDescriptionHandler as SessionDescriptionHandler).peerConnection as RTCPeerConnection;
  }

  /** Lets creating an answer fail, after the offer of the peer has been applied. */
  function failNextAnswer(session: Session, times = 1): void {
    const pc = peerConnection(session);
    const createAnswer = pc.createAnswer;
    pc.createAnswer = (): Promise<never> => {
      expect(pc.signalingState).toBe("have-remote-offer");
      if (--times === 0) {
        pc.createAnswer = createAnswer;
      }
      return Promise.reject(new Error("No answer."));
    };
  }

  /** The outcome of a re-INVITE, or "none" if there is none in time. */
  function inTime(outcome: Promise<string>): Promise<string> {
    return Promise.race([outcome, sleep(2000).then(() => "none")]);
  }

  /** The direction in the last message sent whose first line matches. */
  function lastDirectionSent(user: { transportSendSpy: Mock }, firstLine: RegExp): string | undefined {
    const messages: Array<string> = user.transportSendSpy.mock.calls.map((args) => args[0]);
    const last = messages.filter((message) => firstLine.test(message) && /^CSeq: \d+ INVITE/im.test(message)).pop();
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

  /** True as soon as audio is received and played, false if there is none in time. */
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

  /** Alice calls Bob. */
  async function establishCall(
    onSessionDescriptionHandler?: (sdh: SessionDescriptionHandler) => void
  ): Promise<{ inviter: Inviter; invitation: Invitation }> {
    connectUserFake(alice, bob);
    const invited = new Promise<Invitation>((resolve) => (bob.userAgent.delegate = { onInvite: resolve }));
    const inviter = new Inviter(alice.userAgent, bob.uri);
    inviter.delegate = {
      onSessionDescriptionHandler: (sdh) =>
        onSessionDescriptionHandler && onSessionDescriptionHandler(sdh as SessionDescriptionHandler)
    };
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

      /** Sends a re-INVITE which is refused. */
      function refused(options: SessionInviteOptions, statusCode = 491): Promise<string> {
        refuseNext(mine.transport, statusCode);
        return reinvite(me, options);
      }

      /** The direction with which a re-INVITE of the peer is answered. */
      async function answerToPeer(): Promise<string | undefined> {
        expect(await reinvite(peer)).toBe("accepted");
        return lastDirectionSent(mine, /^SIP\/2.0 200/);
      }

      beforeEach(async () => {
        const { inviter, invitation } = await establishCall();
        [me, peer, mine, theirs] =
          role === "placed" ? [inviter, invitation, alice, bob] : [invitation, inviter, bob, alice];
        play(me);
        play(peer);
        expect(await isHearing(me, 3000)).toBe(true);
        expect(await isHearing(peer, 3000)).toBe(true);
      });

      it("sends a hold and a resume after a refused hold", async () => {
        expect(await refused(hold)).toBe("refused 491");
        expect(await reinvite(me, hold)).toBe("accepted");
        expect(await reinvite(me, resume)).toBe("accepted");
      });

      it("answers the peer sendrecv after a refused hold", async () => {
        await refused(hold);
        expect(await answerToPeer()).toBe("sendrecv");
      });

      it("answers the peer as held after a refused resume", async () => {
        await reinvite(me, hold);
        const held = await answerToPeer();
        expect(held).not.toBe("sendrecv");
        await refused(resume);
        expect(await answerToPeer()).toBe(held);
      });

      it("answers the peer as held after a refused resume by option", async () => {
        await reinvite(me, holdByOption);
        const held = await answerToPeer();
        expect(held).not.toBe("sendrecv");
        await refused(resumeByOption);
        expect(await answerToPeer()).toBe(held);
      });

      for (const [how, options] of [
        ["by modifier", hold],
        ["by option", holdByOption],
        ["with an ICE restart", { sessionDescriptionHandlerOptions: { offerOptions: { iceRestart: true } } }]
      ] as Array<[string, SessionInviteOptions]>) {
        it(`keeps the audio when the first re-INVITE is refused, ${how}`, async () => {
          expect(await refused(options)).toBe("refused 491");
          await sleep(300);
          expect(peerConnection(me).signalingState).toBe("stable");
          expect(peerConnection(me).getTransceivers()[0].direction).toBe("sendrecv");
          expect(await isHearing(me)).toBe(true);
          expect(await isHearing(peer)).toBe(true);
          expect(await answerToPeer()).toBe("sendrecv");
        });
      }

      it("keeps the audio when a hold is refused after a hold and a resume", async () => {
        await reinvite(me, hold);
        await reinvite(me, resume);
        expect(await refused(hold, 488)).toBe("refused 488");
        await sleep(300);
        expect(await isHearing(me)).toBe(true);
        expect(await isHearing(peer)).toBe(true);
      });

      for (const isHold of [false, true]) {
        it(`goes on when video${isHold ? " and a hold are" : " is"} refused`, async () => {
          const sessionDescriptionHandlerOptions = { constraints: { audio: true, video: true }, hold: isHold };
          expect(await refused({ sessionDescriptionHandlerOptions }, 488)).toBe("refused 488");
          expect(me.state).toBe(SessionState.Established);
          await sleep(300);
          expect(await isHearing(me, 3000)).toBe(true);
          expect(await isHearing(peer, 3000)).toBe(true);
          expect(await answerToPeer()).toBe("sendrecv");
          expect(await reinvite(me, hold)).toBe("accepted");
        });
      }

      for (const withoutSdp of [false, true]) {
        it(`can repeat a re-INVITE which could not be sent, ${withoutSdp ? "without" : "with"} SDP`, async () => {
          const deliverAck = holdBackAck(theirs.transport, mine.transport);
          void reinvite(peer);
          await sleep(400);
          expect(await reinvite(me, withoutSdp ? { withoutSdp } : hold)).toBe(ongoing);
          deliverAck();
          await sleep(100);
          expect(await reinvite(me, hold)).toBe("accepted");
          expect(me.state).toBe(SessionState.Established);
        });
      }

      // Control: passes without any rollback too.
      it("leaves the offer alone which it made to the peer's re-INVITE when an own one fails", async () => {
        const deliverAck = holdBackAck(theirs.transport, mine.transport);
        const accepted = reinvite(peer, { withoutSdp: true });
        await sleep(600);
        expect(peerConnection(me).signalingState).toBe("have-local-offer");
        expect(await reinvite(me, hold)).toContain("rejected");
        deliverAck();
        expect(await accepted).toBe("accepted");
        await sleep(300);
        expect(me.state).toBe(SessionState.Established);
        expect(peerConnection(me).signalingState).toBe("stable");
        expect(await reinvite(me, hold)).toBe("accepted");
      });

      it("accepts a re-INVITE of the peer in the same tick as the refusal", async () => {
        let fromPeer: Promise<string> | undefined;
        refuseNext(mine.transport, 491, () => (fromPeer = reinvite(peer)));
        await reinvite(me, hold);
        expect(await fromPeer).toBe("accepted");
        expect(lastDirectionSent(mine, /^SIP\/2.0 200/)).toBe("sendrecv");
        expect(me.state).toBe(SessionState.Established);
        expect(await reinvite(me, hold)).toBe("accepted");
      });

      it("sends the next re-INVITE from inside onReject", async () => {
        refuseNext(mine.transport, 491);
        const next = new Promise<string>((resolve) => {
          me.invite({ ...hold, requestDelegate: { onReject: () => resolve(reinvite(me, hold)) } });
        });
        expect(await next).toBe("accepted");
      });

      // Control: passes without any rollback too.
      it("goes on when it refuses an offer of the peer which cannot be parsed", async () => {
        const restore = filterSent(theirs.transport, (message) =>
          message.startsWith("INVITE ") ? message.replace(/^o=/m, "q=") : message
        );
        expect(await reinvite(peer)).toBe("refused 488");
        restore();
        await sleep(200);
        expect(me.state).toBe(SessionState.Established);
        expect(await isHearing(me)).toBe(true);
      });

      it("goes on when it refuses an offer of the peer which cannot be answered", async () => {
        failNextAnswer(me);
        expect(await reinvite(peer, hold)).toBe("refused 488");
        expect(peerConnection(me).signalingState).toBe("stable");
        expect(me.state).toBe(SessionState.Established);
        await sleep(200);
        expect(await isHearing(me)).toBe(true);
        expect(await isHearing(peer)).toBe(true);
        expect(await reinvite(me)).toBe("accepted");
        expect(lastDirectionSent(mine, /^INVITE /)).toBe("sendrecv");
      });

      it("goes on when the repair after the rollback fails too", async () => {
        await reinvite(me, hold);
        failNextAnswer(me, 2);
        expect(await reinvite(peer)).toBe("refused 488");
        expect(peerConnection(me).signalingState).toBe("stable");
        expect(me.state).toBe(SessionState.Established);
        expect(await reinvite(me, resume)).toBe("accepted");
        expect(lastDirectionSent(mine, /^INVITE /)).toBe("sendrecv");
        expect(await isHearing(me)).toBe(true);
        expect(await isHearing(peer)).toBe(true);
      });

      // The signaling state changes four times: the offer is applied and rolled back, the previous one applied and answered.
      for (const [own, change] of [
        ["is sent", 1],
        ["is sent", 2],
        ["is sent", 3],
        ["gets the camera", 3],
        ["is sent", 4]
      ]) {
        it(`goes on when an own re-INVITE ${own} at change ${change} of refusing an offer of the peer`, async () => {
          const video = { sessionDescriptionHandlerOptions: { constraints: { audio: true, video: true } } };
          const get = fakeMedia.get;
          let now = (): void => expect.fail("Not waiting.");
          const moment = new Promise<void>((resolve) => (now = resolve));
          const getMedia = vi.spyOn(fakeMedia, "get").mockImplementation((wanted) => moment.then(() => get(wanted)));
          let changes = 0;
          let outcome: Promise<string> | undefined = own === "is sent" ? undefined : reinvite(me, video);
          peerConnection(me).addEventListener("signalingstatechange", () => {
            if (++changes === change) {
              expect(getMedia.mock.calls.length).toBe(own === "is sent" ? 0 : 1);
              outcome = outcome || reinvite(me);
              now();
            }
          });
          failNextAnswer(me);
          expect(await reinvite(peer)).toBe("refused 488");
          expect(await inTime(outcome as Promise<string>)).not.toBe("none");
          expect(me.state).toBe(SessionState.Established);
          expect(peerConnection(me).signalingState).toBe("stable");
          await sleep(300);
          expect(await isHearing(me, 3000)).toBe(true);
          expect(await isHearing(peer, 3000)).toBe(true);
          expect(await reinvite(me, video)).toBe("accepted");
        });
      }

      it("rolls back an offer of the peer which cannot be answered while an own re-INVITE waits for the camera", async () => {
        const getMedia = fakeMedia.get;
        let allowCamera = (): void => expect.fail("The camera was not asked for.");
        const allowed = new Promise<void>((resolve) => (allowCamera = resolve));
        const camera = vi
          .spyOn(fakeMedia, "get")
          .mockImplementation((constraints) => allowed.then(() => getMedia(constraints)));
        const own = reinvite(me, { sessionDescriptionHandlerOptions: { constraints: { audio: true, video: true } } });
        failNextAnswer(me);
        expect(await reinvite(peer)).toBe("refused 488");
        expect(peerConnection(me).signalingState).toBe("stable");
        expect(camera).toHaveBeenCalledTimes(1);
        allowCamera();
        expect(await inTime(own)).toBe("accepted");
        expect(me.state).toBe(SessionState.Established);
      });

      // Control: passes without any rollback too.
      it("reports the refusal if the peer hangs up during the repair", async () => {
        refuseNext(mine.transport, 491, () => void peer.bye());
        expect(await inTime(reinvite(me, hold))).toBe("refused 491");
        expect(me.state).toBe(SessionState.Terminated);
      });

      it("calls onReject and logs no error if the call was ended before the refusal", async () => {
        const error = vi.spyOn(me["logger"], "error");
        refuseNext(mine.transport, 488);
        const outcome = new Promise<string>((resolve) => {
          void me.invite({ ...hold, requestDelegate: { onReject: () => resolve("refused") } }).then(() => me.bye());
        });
        expect(await inTime(outcome)).toBe("refused");
        expect(me.state).toBe(SessionState.Terminated);
        expect(error.mock.calls).toStrictEqual([]);
      });

      it("reports that a re-INVITE could not be sent if the peer hangs up during the repair", async () => {
        holdBackAck(theirs.transport, mine.transport);
        void reinvite(peer);
        await sleep(400);
        const sdh = me.sessionDescriptionHandler as SessionDescriptionHandler;
        const rollbackDescription = sdh.rollbackDescription.bind(sdh);
        vi.spyOn(sdh, "rollbackDescription").mockImplementation(() => {
          void peer.bye();
          return rollbackDescription();
        });
        expect(await inTime(reinvite(me, hold))).toBe(ongoing);
        expect(me.state).toBe(SessionState.Terminated);
      });

      for (const [what, options] of [
        ["resume", {}],
        [
          "resume which added video",
          { sessionDescriptionHandlerOptions: { constraints: { audio: true, video: true } } }
        ]
      ] as Array<[string, SessionInviteOptions]>) {
        it(`stays held by modifier after a refused ${what}`, async () => {
          const currentDirection = (): unknown => peerConnection(me).getTransceivers()[0].currentDirection;
          const offerSendrecv = (description: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> => {
            const sdp = description.sdp?.replace(/a=(sendonly|recvonly|inactive)/, "a=sendrecv");
            return Promise.resolve(description.type === "offer" ? { type: "offer", sdp } : description);
          };
          await reinvite(me, hold);
          expect(await reinvite(peer, { sessionDescriptionHandlerModifiers: [offerSendrecv] })).toBe("accepted");
          const held = currentDirection();
          expect(held).toBe("inactive");
          expect(await refused({ ...resume, ...options })).toBe("refused 491");
          expect(peerConnection(me).signalingState).toBe("stable");
          expect(currentDirection()).toBe(held);
        });
      }

      it("resumes a call held by modifier after a refused resume which added video", async () => {
        const video = { sessionDescriptionHandlerOptions: { constraints: { audio: true, video: true } } };
        await reinvite(me, hold);
        expect(await refused({ ...resume, ...video })).toBe("refused 491");
        expect(await reinvite(me, resume)).toBe("accepted");
        expect(lastDirectionSent(mine, /^INVITE /)).toBe("sendrecv");
        expect(await isHearing(me, 3000)).toBe(true);
        expect(await isHearing(peer, 3000)).toBe(true);
      });

      it("goes on when a transceiver is stopped before the refusal", async () => {
        const video = { sessionDescriptionHandlerOptions: { constraints: { audio: true, video: true } } };
        expect(await reinvite(me, video)).toBe("accepted");
        const pc = peerConnection(me);
        pc.addEventListener("signalingstatechange", () => pc.getTransceivers()[1].stop(), { once: true });
        expect(await refused({ ...video, ...hold })).toBe("refused 491");
        expect(me.state).toBe(SessionState.Established);
        expect(await isHearing(me, 3000)).toBe(true);
        expect(await reinvite(me)).toBe("accepted");
      });

      it("reports the outcome to the delegate given to applyHoldAction() and applyTalkAction()", async () => {
        const outcome = (action: (delegate: SessionInviteOptions["requestDelegate"]) => Promise<void>) =>
          new Promise<string>((resolve) => {
            void action({ onAccept: () => resolve("accepted"), onReject: () => resolve("refused") });
          });
        refuseNext(mine.transport, 491);
        expect(await outcome((delegate) => applyHoldAction(me, delegate))).toBe("refused");
        expect(await outcome((delegate) => applyHoldAction(me, delegate))).toBe("accepted");
        refuseNext(mine.transport, 491);
        expect(await outcome((delegate) => applyTalkAction(me, TalkAction.Talk, delegate))).toBe("refused");
        expect(await outcome((delegate) => applyTalkAction(me, TalkAction.Talk, delegate))).toBe("accepted");
      });

      describe("which adds video", () => {
        const constraints = { audio: true, video: true };
        const video: SessionInviteOptions = {
          sessionDescriptionHandlerOptions: { constraints }
        } as SessionInviteOptions;
        const holds: Array<[string, SessionInviteOptions, SessionInviteOptions]> = [
          [
            "by option",
            { sessionDescriptionHandlerOptions: { hold: true } } as SessionInviteOptions,
            { sessionDescriptionHandlerOptions: { hold: false } } as SessionInviteOptions
          ],
          [
            "by modifier",
            { sessionDescriptionHandlerModifiers: [holdModifier] },
            { sessionDescriptionHandlerModifiers: [resumeModifier] }
          ]
        ];
        const [, holdByOption] = holds[0];

        const handler = (session: Session): SessionDescriptionHandler =>
          session.sessionDescriptionHandler as SessionDescriptionHandler;
        /** The transceivers in use. Chrome keeps one which was stopped before it had a mid. */
        const transceivers = (session: Session): Array<RTCRtpTransceiver> =>
          peerConnection(session)
            .getTransceivers()
            .filter(({ direction }) => direction !== "stopped");
        const sent = (session: Session): Array<string> =>
          transceivers(session)
            .filter(({ sender }) => sender.track)
            .map(({ sender }) => `${sender.track?.kind} ${sender.track?.readyState}`);
        const local = (session: Session): Array<string> =>
          handler(session)
            .localMediaStream.getTracks()
            .map((track) => `${track.kind} ${track.readyState}`);
        const videoTransceivers = (session: Session): Array<RTCRtpTransceiver> =>
          transceivers(session).filter(({ receiver }) => receiver.track.kind === "video");

        /** The camera is sent: it is live, and its transceiver has a media section of its own. */
        const sendsVideo = (session: Session): boolean =>
          videoTransceivers(session).some(
            ({ sender, mid, currentDirection }) =>
              sender.track?.readyState === "live" && mid !== null && /^send/.test(currentDirection || "")
          );
        function lastOffer(user: { transportSendSpy: Mock }): string {
          const messages: Array<string> = user.transportSendSpy.mock.calls.map((args) => args[0]);
          return messages.filter((message) => message.startsWith("INVITE ")).pop() || "";
        }

        let getMedia: typeof fakeMedia.get;
        let camera: Mock<typeof fakeMedia.get>;
        let removed: Array<MediaStreamTrack>;

        /** The camera is off, and the call has the audio it had. */
        function expectAudioOnly(): void {
          expect(sent(me)).toStrictEqual(["audio live"]);
          expect(local(me)).toStrictEqual(["audio live"]);
          expect(peerConnection(me).signalingState).toBe("stable");
          expect(me.state).toBe(SessionState.Established);
        }

        async function expectAudioBothWays(): Promise<void> {
          expect(await Promise.all([isHearing(me, 3000), isHearing(peer, 3000)])).toStrictEqual([true, true]);
        }

        beforeEach(() => {
          getMedia = fakeMedia.get;
          camera = vi.spyOn(fakeMedia, "get");
          removed = [];
          handler(me).localMediaStream.addEventListener("removetrack", ({ track }) => removed.push(track));
        });

        for (const statusCode of [488, 491, 302]) {
          it(`turns the camera off after a ${statusCode}`, async () => {
            refuse(mine.transport, statusCode);
            const [first] = handler(me).localMediaStream.getAudioTracks();
            expect(await reinvite(me, video)).toBe(`refused ${statusCode}`);
            // The handler asks for both, so every upgrade replaces the microphone too. That one stays.
            const stream: MediaStream = await camera.mock.results[0].value;
            expect(stream.getVideoTracks()[0].readyState).toBe("ended");
            expect(removed).toStrictEqual([first, stream.getVideoTracks()[0]]);
            expectAudioOnly();
            expect(handler(me).localMediaStream.getTracks()).toStrictEqual(stream.getAudioTracks());
            await expectAudioBothWays();
          });
        }

        for (const [how, hold, resume] of holds) {
          it(`a peer without video accepts the hold and the resume, ${how}`, async () => {
            refuse(mine.transport, 488);
            await reinvite(me, video);
            for (const [options, offered] of [
              [hold, "sendonly"],
              [resume, "sendrecv"]
            ] as Array<[SessionInviteOptions, string]>) {
              expect(await reinvite(me, options)).toBe("accepted");
              expect(lastOffer(mine)).not.toContain("m=video");
              expect(lastDirectionSent(mine, /^INVITE /)).toBe(offered);
            }
            await expectAudioBothWays();
          });
        }

        it("the BroadSoft helpers hold and resume, and fail for no sender", async () => {
          refuse(mine.transport, 488);
          await reinvite(me, video);
          const warn = vi.spyOn(Logger.prototype, "warn");
          const outcome = (action: (delegate: SessionInviteOptions["requestDelegate"]) => Promise<void>) =>
            new Promise<string>((resolve) => {
              void action({ onAccept: () => resolve("accepted"), onReject: () => resolve("refused") });
            });
          expect(await outcome((delegate) => applyHoldAction(me, delegate))).toBe("accepted");
          await sleep(700); // what was sent before is still being played
          expect(await isHearing(peer, 500)).toBe(false);
          expect(await outcome((delegate) => applyTalkAction(me, TalkAction.Talk, delegate))).toBe("accepted");
          await expectAudioBothWays();
          expect(warn.mock.calls.filter(([message]) => /^Failed to .* sending/.test(message))).toStrictEqual([]);
        });

        it("a second upgrade gets the camera again and is accepted", async () => {
          const restore = refuse(mine.transport, 488);
          await reinvite(me, video);
          restore();
          expect(await reinvite(me, video)).toBe("accepted");
          expect(camera.mock.calls).toStrictEqual([[constraints], [constraints]]);
          expect(sent(me)).toStrictEqual(["audio live", "video live"]);
          expect(sendsVideo(me)).toBe(true);
          expect(local(me)).toStrictEqual(["audio live", "video live"]);
          expect(lastOffer(mine).match(/^m=video [1-9]/gm)?.length).toBe(1);
          expect(handler(peer).remoteMediaStream.getVideoTracks().length).toBe(1);
          await expectAudioBothWays();
          expect(await reinvite(me, holdByOption)).toBe("accepted");
        });

        it("three refused upgrades leave nothing behind", async () => {
          const restore = refuse(mine.transport, 488);
          for (let i = 0; i < 3; i++) {
            expect(await reinvite(me, video)).toBe("refused 488");
            expectAudioOnly();
          }
          expect(await reinvite(me)).toBe("accepted");
          expect(transceivers(me).length).toBe(1);
          restore();
          expect(await reinvite(me, video)).toBe("accepted");
          expect(sent(me)).toStrictEqual(["audio live", "video live"]);
          expect(sendsVideo(me)).toBe(true);
          await expectAudioBothWays();
        });

        it("a refused upgrade with a hold leaves the call as it was", async () => {
          const restore = refuse(mine.transport, 488);
          const options = { constraints, hold: true };
          expect(await reinvite(me, { sessionDescriptionHandlerOptions: options })).toBe("refused 488");
          restore();
          expectAudioOnly();
          await expectAudioBothWays();
          expect(await reinvite(peer)).toBe("accepted");
          expect(lastDirectionSent(mine, /^SIP\/2.0 200/)).toBe("sendrecv");
        });

        it("the camera is off, and video can be asked for, inside onReject", async () => {
          const restore = refuse(mine.transport, 488);
          let inside: Array<string> = [];
          const next = new Promise<string>((resolve) => {
            const onReject = (): void => {
              inside = sent(me);
              restore();
              resolve(reinvite(me, video));
            };
            void me.invite({ ...video, requestDelegate: { onReject } });
          });
          expect(await next).toBe("accepted");
          expect(inside).toStrictEqual(["audio live"]);
          expect(camera).toHaveBeenCalledTimes(2);
          expect(sent(me)).toStrictEqual(["audio live", "video live"]);
          expect(sendsVideo(me)).toBe(true);
        });

        it("turns the camera off if the re-INVITE could not be sent", async () => {
          const deliverAck = holdBackAck(theirs.transport, mine.transport);
          void reinvite(peer);
          await sleep(400);
          expect(await reinvite(me, video)).toBe(ongoing);
          expectAudioOnly();
          expect(removed.map(({ kind }) => kind)).toStrictEqual(["audio", "video"]);
          deliverAck();
          await sleep(100);
          refuse(mine.transport, 488);
          expect(await reinvite(me, holdByOption)).toBe("accepted");
        });

        it("turns the camera off if there is no offer, because a modifier failed", async () => {
          const sessionDescriptionHandlerModifiers = [(): Promise<never> => Promise.reject(new Error("No offer."))];
          expect(await reinvite(me, { ...video, sessionDescriptionHandlerModifiers })).toBe("rejected: No offer.");
          expectAudioOnly();
          expect(removed.map(({ kind }) => kind)).toStrictEqual(["audio", "video"]);
          refuse(mine.transport, 488);
          expect(await reinvite(me, holdByOption)).toBe("accepted");
        });

        it("asks for the camera again after the user had denied it", async () => {
          camera.mockImplementationOnce(() => Promise.reject(new DOMException("Denied", "NotAllowedError")));
          expect(await reinvite(me, video)).toBe("rejected: Denied");
          expectAudioOnly();
          expect(await reinvite(me, video)).toBe("accepted");
          expect(camera).toHaveBeenCalledTimes(2);
          expect(sent(me)).toStrictEqual(["audio live", "video live"]);
          expect(sendsVideo(me)).toBe(true);
        });

        it("keeps a microphone which was replaced, and its constraints, but not the camera", async () => {
          const restore = refuse(mine.transport, 488);
          const first = handler(me).localMediaStream.getAudioTracks()[0];
          const other = { audio: { echoCancellation: false } };
          const options = { constraints: { ...other, video: true } } as unknown as { constraints: typeof constraints };
          expect(await reinvite(me, { sessionDescriptionHandlerOptions: options })).toBe("refused 488");
          const second = (await camera.mock.results[0].value).getAudioTracks()[0];
          expect([first.readyState, second.readyState]).toStrictEqual(["ended", "live"]);
          expect(handler(me).localMediaStream.getTracks()).toStrictEqual([second]);
          expectAudioOnly();
          await expectAudioBothWays();
          // The same constraints again: the microphone is not opened a second time.
          expect(await reinvite(me, { sessionDescriptionHandlerOptions: { constraints: other } } as never)).toBe(
            "accepted"
          );
          expect(camera).toHaveBeenCalledTimes(1);
          restore();
          expect(await reinvite(me, { sessionDescriptionHandlerOptions: options })).toBe("accepted");
          expect(sent(me)).toStrictEqual(["audio live", "video live"]);
          expect(sendsVideo(me)).toBe(true);
        });

        // If the peer only sends video, addTrack() takes the transceiver there is. Otherwise it makes one of its own.
        for (const offered of ["sendrecv", "sendonly"]) {
          it(`goes on receiving the video which the peer offered ${offered}`, async () => {
            const modifier = ({ type, sdp = "" }: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> =>
              Promise.resolve({ type, sdp: sdp.replace(/(m=video[^]*?a=)sendrecv/, `$1${offered}`) });
            expect(await reinvite(peer, { ...video, sessionDescriptionHandlerModifiers: [modifier] })).toBe("accepted");
            peer.sessionDescriptionHandlerModifiersReInvite = [];
            const received = handler(me).remoteMediaStream.getVideoTracks()[0];
            expect(sent(me)).toStrictEqual(["audio live"]);
            const now = (): unknown => videoTransceivers(me).map(({ mid, direction }) => [mid, direction]);
            const before = now();
            const restore = refuse(mine.transport, 488);
            expect(await reinvite(me, video)).toBe("refused 488");
            expectAudioOnly();
            expect(now()).toStrictEqual(before);
            restore();
            expect(await reinvite(me)).toBe("accepted");
            expect(lastOffer(mine).match(/^m=video \d/gm)?.length).toBe(1);
            expect(handler(me).remoteMediaStream.getVideoTracks()).toStrictEqual([received]);
            expect(received.readyState).toBe("live");
            expect(videoTransceivers(peer)[0].currentDirection).toMatch(/^send/);
            await expectAudioBothWays();
            expect(await reinvite(me, video)).toBe("accepted");
            expect(sent(me)).toStrictEqual(["audio live", "video live"]);
            expect(sendsVideo(me)).toBe(true);
          });
        }

        for (const outcome of ["refused 488", "accepted"]) {
          it(`${outcome === "accepted" ? "control: " : ""}${outcome}, an upgrade whose camera came while an offer of the peer was refused`, async () => {
            let allow = (): void => expect.fail("The camera was not asked for.");
            const allowed = new Promise<void>((resolve) => (allow = resolve));
            camera.mockImplementation((wanted) => allowed.then(() => getMedia(wanted)));
            const restore = refuse(mine.transport, 488, outcome === "accepted" ? /^$^/ : undefined);
            const own = reinvite(me, video);
            const pc = peerConnection(me);
            const createAnswer = pc.createAnswer;
            pc.createAnswer = (): Promise<never> => {
              pc.createAnswer = createAnswer;
              return Promise.reject(new Error("No answer."));
            };
            expect(await reinvite(peer)).toBe("refused 488");
            allow();
            expect(await own).toBe(outcome);
            restore();
            if (outcome !== "accepted") {
              expectAudioOnly();
            }
            expect(await reinvite(me, video)).toBe("accepted");
            expect(camera).toHaveBeenCalledTimes(outcome === "accepted" ? 1 : 2);
            expect(sent(me)).toStrictEqual(["audio live", "video live"]);
            expect(sendsVideo(me)).toBe(true);
          });
        }

        it("the call goes on if the offer of a second upgrade fails when it is repeated", async () => {
          const restore = refuse(mine.transport, 491);
          await reinvite(me, video);
          restore();
          let offers = 0;
          const modifier = (description: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> =>
            ++offers === 2 ? Promise.reject(new Error("No second offer.")) : Promise.resolve(description);
          expect(await reinvite(me, { ...video, sessionDescriptionHandlerModifiers: [modifier] })).toBe(
            "rejected: No second offer."
          );
          expectAudioOnly();
          await expectAudioBothWays();
          expect(await reinvite(peer)).toBe("accepted");
          expect(await reinvite(me, holdByOption)).toBe("accepted");
          expect(lastOffer(mine)).not.toContain("m=video");
        });

        for (const wanted of [false, true]) {
          it(`${wanted ? "control: " : ""}the peer can add video after a refused upgrade, ${wanted ? "and gets ours" : "without ours"}`, async () => {
            const restore = refuse(mine.transport, 491);
            await reinvite(me, video);
            restore();
            if (wanted) {
              me.sessionDescriptionHandlerOptionsReInvite = { constraints };
            }
            for (let i = 0; i < 2; i++) {
              expect(await reinvite(peer, video)).toBe("accepted");
              expect(videoTransceivers(me).map(({ currentDirection }) => currentDirection)).toStrictEqual(["sendrecv"]);
              expect(sendsVideo(peer)).toBe(true);
              expect(sendsVideo(me)).toBe(wanted);
            }
            expect(handler(me).remoteMediaStream.getVideoTracks().length).toBe(1);
            expect(await reinvite(me, video)).toBe("accepted");
            expect(sendsVideo(me)).toBe(true);
            await expectAudioBothWays();
          });
        }

        // Controls: they pass on main.
        it("control: an upgrade uses the transceiver on which the peer only sends video", async () => {
          const modifier = ({ type, sdp = "" }: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> =>
            Promise.resolve({ type, sdp: sdp.replace(/(m=video[^]*?a=)sendrecv/, "$1sendonly") });
          expect(await reinvite(peer, { ...video, sessionDescriptionHandlerModifiers: [modifier] })).toBe("accepted");
          peer.sessionDescriptionHandlerModifiersReInvite = [];
          expect(await reinvite(me, video)).toBe("accepted");
          expect(lastOffer(mine).match(/^m=video /gm)?.length).toBe(1);
          expect(sendsVideo(me)).toBe(true);
        });

        it("control: answers an offer without video after a refused upgrade, also if video is wanted", async () => {
          const restore = refuse(mine.transport, 488);
          await reinvite(me, video);
          restore();
          me.sessionDescriptionHandlerOptionsReInvite = { constraints };
          expect(await reinvite(peer)).toBe("accepted");
          expect(peerConnection(me).signalingState).toBe("stable");
          expect(await reinvite(me)).toBe("accepted");
          expect(sendsVideo(me)).toBe(true);
        });

        it("control: an accepted upgrade keeps its video when an offer of the peer cannot be parsed", async () => {
          expect(await reinvite(me, video)).toBe("accepted");
          const restore = filterSent(theirs.transport, (message) =>
            message.startsWith("INVITE ") ? message.replace(/^o=/m, "q=") : message
          );
          expect(await reinvite(peer)).toBe("refused 488");
          restore();
          expect(local(me)).toStrictEqual(["audio live", "video live"]);
          expect(sendsVideo(me)).toBe(true);
        });

        it("control: an accepted upgrade keeps its video, also when a later hold is refused", async () => {
          expect(await reinvite(me, video)).toBe("accepted");
          const restore = refuse(mine.transport, 491, /./);
          expect(await reinvite(me, holdByOption)).toBe("refused 491");
          restore();
          expect(sent(me)).toStrictEqual(["audio live", "video live"]);
          expect(local(me)).toStrictEqual(["audio live", "video live"]);
          expect(removed.map(({ kind }) => kind)).toStrictEqual(["audio"]);
          expect(await reinvite(me)).toBe("accepted");
          expect(lastOffer(mine)).toMatch(/^m=video [1-9]/m);
          await expectAudioBothWays();
        });

        it("control: a peer which only rejects the video section is no refusal", async () => {
          peer.sessionDescriptionHandlerModifiersReInvite = [
            ({ type, sdp = "" }): Promise<RTCSessionDescriptionInit> =>
              Promise.resolve({
                type,
                sdp: type === "offer" ? sdp : sdp.replace(/m=video \d+/, "m=video 0").replace("BUNDLE 0 1", "BUNDLE 0")
              })
          ];
          expect(await reinvite(me, video)).toBe("accepted");
          expect(peerConnection(me).currentRemoteDescription?.sdp).toContain("m=video 0 ");
          expect(local(me)).toStrictEqual(["audio live", "video live"]);
          refuse(mine.transport, 488);
          expect(await reinvite(me, holdByOption)).toBe("accepted");
          expect(lastOffer(mine)).toMatch(/^m=video 0 /m);
        });

        it("control: a refused re-INVITE with other audio constraints keeps the new microphone", async () => {
          const restore = refuse(mine.transport, 491, /./);
          const options = { constraints: { audio: { echoCancellation: false } } } as never;
          expect(await reinvite(me, { sessionDescriptionHandlerOptions: options })).toBe("refused 491");
          restore();
          expect(camera).toHaveBeenCalledTimes(1);
          expectAudioOnly();
          expect(await reinvite(me, { sessionDescriptionHandlerOptions: options })).toBe("accepted");
          expect(camera).toHaveBeenCalledTimes(1);
          await expectAudioBothWays();
        });
      });
    });
  }

  it("keeps the transport after a refused hold if the peer does not support BUNDLE", async () => {
    filterSent(alice.transport, (message) => message.replace("a=group:BUNDLE", "a=xgrou:BUNDLE"));
    const { inviter, invitation } = await establishCall();
    play(inviter);
    play(invitation);
    expect(await isHearing(invitation, 3000)).toBe(true);
    const pc = peerConnection(invitation);
    const states: Array<string> = [];
    pc.addEventListener("signalingstatechange", () => states.push(pc.signalingState));
    refuseNext(bob.transport, 491);
    expect(await reinvite(invitation, hold)).toBe("refused 491");
    expect(states).toStrictEqual(["have-local-offer", "stable"]); // the offer was replaced, and not rolled back
    expect(await isHearing(invitation)).toBe(true);
    expect(await isHearing(inviter)).toBe(true);
  });

  // The refusing side rolls back the offer of its peer, and the refused side its own.
  for (const refused of ["placed", "answered"]) {
    it(`goes on when an offer of the side that ${refused} the call which stops the first media section is refused`, async () => {
      const { inviter, invitation } = await establishCall((sdh) => sdh.peerConnection?.addTransceiver("video"));
      const [from, to] = refused === "placed" ? [inviter, invitation] : [invitation, inviter];
      play(from);
      play(to);
      expect(await isHearing(from, 3000)).toBe(true);
      const video = peerConnection(from)
        .getTransceivers()
        .find((transceiver) => transceiver.receiver.track.kind === "video");
      expect(video?.mid).toBe("0");
      video?.stop();
      failNextAnswer(to);
      expect(await reinvite(from)).toBe("refused 488");
      for (const session of [from, to]) {
        expect(session.state).toBe(SessionState.Established);
        expect(peerConnection(session).signalingState).toBe("stable");
      }
      await sleep(300);
      expect(await isHearing(from, 3000)).toBe(true);
      expect(await isHearing(to, 3000)).toBe(true);
      expect(await reinvite(to)).toBe("accepted");
      expect(await reinvite(from)).toBe("accepted");
    });
  }

  it("SessionManager.hold() can be repeated after a refusal, and the peer is answered sendrecv in between", async () => {
    const manager = new SessionManager("wss://example.com", {
      aor: "sip:carol@example.com",
      userAgentOptions: {
        transportConstructor: TransportFake,
        sessionDescriptionHandlerFactory: defaultSessionDescriptionHandlerFactory(fakeMediaStreamFactory),
        sessionDescriptionHandlerFactoryOptions: localIceOptions
      }
    });
    await manager.connect();
    const carol = manager.userAgent.transport as TransportFake;
    const transportSendSpy = vi.spyOn(carol, "send");
    connectUserFake({ ...alice, transport: carol }, bob);
    const invited = new Promise<Invitation>((resolve) => (bob.userAgent.delegate = { onInvite: resolve }));
    const session = await manager.call("sip:bob@example.com");
    const invitation = await invited;
    await invitation.accept();
    await sleep(500);

    refuseNext(carol, 491);
    await manager.hold(session);
    await sleep(500);
    expect(manager.isHeld(session)).toBe(false);
    expect(await reinvite(invitation)).toBe("accepted");
    expect(lastDirectionSent({ transportSendSpy }, /^SIP\/2.0 200/)).toBe("sendrecv");

    await manager.hold(session);
    await sleep(500);
    expect(manager.isHeld(session)).toBe(true);
    expect(session.state).toBe(SessionState.Established);
    expect(lastDirectionSent({ transportSendSpy }, /^INVITE /)).toBe("sendonly");
    await manager.disconnect();
  });

  it("rollbackDescription() rolls back a first offer, and does nothing if there is none", async () => {
    const inviter = new Inviter(alice.userAgent, bob.uri);
    const sdh = defaultSessionDescriptionHandlerFactory(fakeMediaStreamFactory)(
      inviter,
      localIceOptions
    ) as SessionDescriptionHandler;
    await sdh.getDescription();
    expect(sdh.peerConnection?.signalingState).toBe("have-local-offer");
    await sdh.rollbackDescription();
    expect(sdh.peerConnection?.signalingState).toBe("stable");
    await sdh.rollbackDescription();
    expect(sdh.peerConnection?.signalingState).toBe("stable");
    sdh.close();
  });

  it("rollbackDescription() restores the directions when an offer of the peer could not be answered", async () => {
    const inviter = new Inviter(alice.userAgent, bob.uri);
    const [mine, theirs] = [0, 1].map(
      () =>
        defaultSessionDescriptionHandlerFactory(fakeMediaStreamFactory)(
          inviter,
          localIceOptions
        ) as SessionDescriptionHandler
    );
    const options = { constraints: { audio: true, video: true } };
    await mine.setDescription((await theirs.getDescription(options)).body, options);
    await theirs.setDescription((await mine.getDescription(options)).body, options);
    const directions = (): Array<string> | undefined =>
      mine.peerConnection?.getTransceivers().map((transceiver) => transceiver.direction);
    expect(directions()).toStrictEqual(["sendrecv", "sendrecv"]);

    // The peer holds the audio and takes the video out.
    const offer = (await theirs.getDescription({ ...options, hold: true })).body.replace(/m=video \d+/, "m=video 0");
    await mine.setDescription(offer, options);
    const failure = (): Promise<never> => Promise.reject(new Error("No answer."));
    await expect(mine.getDescription(options, [failure])).rejects.toThrow(/^No answer\.$/);
    expect(directions()).toStrictEqual(["recvonly", "stopped"]);
    await mine.rollbackDescription();
    expect(mine.peerConnection?.signalingState).toBe("stable");
    expect(directions()).toStrictEqual(["sendrecv"]); // what is stopped cannot be brought back
    mine.close();
    theirs.close();
  });
});
