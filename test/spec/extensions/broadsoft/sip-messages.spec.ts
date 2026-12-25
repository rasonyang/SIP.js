import {
  BroadSoft,
  Invitation,
  Inviter,
  Session,
  SessionDescriptionHandler,
  SessionState,
  UserAgentOptions,
  Web
} from "../../../../lib/index.js";
import { Logger } from "../../../../lib/core/index.js";
import {
  body,
  header,
  settle,
  statusCode,
  SwitchCall,
  SwitchFake,
  SwitchRequestOptions
} from "../../../support/api/switch-fake.js";
import { makeUserFake, UserFake } from "../../../support/api/user-fake.js";

/**
 * What the BroadSoft extension does, seen from the wire: a switch sends SIP messages as text to a phone, which is the
 * whole library with an application like the one in the README of the extension, and the messages the phone sends are
 * checked. Only the public API is used, so that these specs hold however the extension is built inside.
 */
describe("BroadSoft SIP messages", () => {
  let phone: UserFake;
  let peer: SwitchFake;
  /** The sessions of the phone, in the order they came or were made. */
  let sessions: Array<Session>;
  /** What the callbacks of the application were told, and the errors which the extension has logged. */
  let events: Array<string>;
  /** What handleRemoteControlNotification() resolved with. */
  let handled: Array<boolean>;
  let logger: Logger;
  let autoAnswer: BroadSoft.AutoAnswerOptions;
  let scheduled: Array<BroadSoft.AutoAnswerHandle | false>;

  function onNotify(session: Session): void {
    const options: BroadSoft.RemoteControlOptions = {
      enabled: true,
      onTalkEvent: (action) => events.push(`talk event: ${action}`),
      onHoldEvent: (action) => events.push(`hold event: ${action}`),
      logger
    };
    session.delegate = {
      onNotify: (notification): void => {
        if (BroadSoft.isBroadSoftNotification(notification)) {
          BroadSoft.handleRemoteControlNotification(session, notification, options).then((result) =>
            handled.push(result)
          );
        } else {
          events.push(`other event: ${notification.request.getHeader("event")}`);
        }
        notification.accept();
      }
    };
  }

  async function startPhone(options: UserAgentOptions = {}): Promise<void> {
    phone = await makeUserFake("bob", "example.com", "Bob", options);
    logger = phone.userAgent.getLogger("BroadSoft");
    spyOn(logger, "error").and.callFake((message) => events.push(`error: ${message}`));
    autoAnswer.logger = logger;
    phone.userAgent.delegate = {
      onInvite: (invitation: Invitation): void => {
        sessions.push(invitation);
        onNotify(invitation);
        scheduled.push(BroadSoft.handleAutoAnswer(invitation, autoAnswer));
      }
    };
    peer = new SwitchFake(phone);
  }

  beforeEach(() => {
    sessions = [];
    events = [];
    handled = [];
    scheduled = [];
    autoAnswer = {
      enabled: true,
      onBeforeAutoAnswer: (delay): number => events.push(`before auto-answer: ${delay}`),
      onAfterAutoAnswer: (): number => events.push("after auto-answer")
    };
  });

  afterEach(async () => {
    await phone.userAgent.stop();
  });

  describe("auto-answer", () => {
    beforeEach(async () => {
      jasmine.clock().install();
      await startPhone();
    });

    afterEach(() => {
      jasmine.clock().uninstall();
    });

    async function pass(ms: number): Promise<void> {
      jasmine.clock().tick(ms);
      await settle();
    }

    async function ringing(...headers: Array<string>): Promise<string> {
      const invite = peer.invite({ headers, body: "SDP OFFER" });
      await peer.ringing(invite);
      await settle();
      return invite;
    }

    it("answers at once with answer-after=0", async () => {
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=0");
      await pass(0);
      expect(peer.statusCodes(invite)).toEqual([100, 180, 200]);
      expect(events).toEqual(["before auto-answer: 0", "after auto-answer"]);
      expect(sessions[0].state).toBe(SessionState.Established);
    });

    it("answers after the delay, and not before", async () => {
      const invite = await ringing("Call-Info: <sip:switch.example.com>;Answer-After=2");
      await pass(1999);
      expect(peer.statusCodes(invite)).toEqual([100, 180]);
      expect(events).toEqual(["before auto-answer: 2"]);
      await pass(1);
      expect(peer.statusCodes(invite)).toEqual([100, 180, 200]);
      expect(events).toEqual(["before auto-answer: 2", "after auto-answer"]);
    });

    it("takes the first Call-Info header which has the parameter", async () => {
      const invite = await ringing(
        "Call-Info: <http://example.com/bob.jpg>; purpose=icon",
        "Call-Info: <sip:switch.example.com>; answer-after=1",
        "Call-Info: <sip:switch.example.com>; answer-after=5"
      );
      await pass(1000);
      expect(peer.statusCodes(invite)).toEqual([100, 180, 200]);
    });

    it("takes the delay of the application if it has set one", async () => {
      autoAnswer.delayOverride = 3;
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=0");
      await pass(2999);
      expect(peer.statusCodes(invite)).toEqual([100, 180]);
      await pass(1);
      expect(peer.statusCodes(invite)).toEqual([100, 180, 200]);
    });

    [
      ["no Call-Info header", "Subject: none"],
      ["no answer-after", "Call-Info: <sip:switch.example.com>; purpose=info"],
      ["a delay with a unit", "Call-Info: <sip:switch.example.com>; answer-after=1s"],
      ["a negative delay", "Call-Info: <sip:switch.example.com>; answer-after=-1"],
      ["a fraction", "Call-Info: <sip:switch.example.com>; answer-after=0.5"],
      ["no value", "Call-Info: <sip:switch.example.com>; answer-after="],
      ["no URI", "Call-Info: answer-after=0"]
    ].forEach(([what, line]) => {
      it(`keeps ringing with ${what}`, async () => {
        const invite = await ringing(line);
        await pass(10000);
        expect(scheduled).toEqual([false]);
        expect(peer.statusCodes(invite)).toEqual([100, 180]);
        expect(events).toEqual([]);
      });
    });

    it("keeps ringing if the application has not enabled it", async () => {
      autoAnswer.enabled = false;
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=0");
      await pass(10000);
      expect(scheduled).toEqual([false]);
      expect(peer.statusCodes(invite)).toEqual([100, 180]);
    });

    it("does not answer a call which the switch has cancelled", async () => {
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=2");
      await pass(1000);
      const cancel = peer.cancel(invite);
      await pass(10000);
      expect(peer.statusCodes(cancel)).toEqual([200]);
      expect(peer.statusCodes(invite)).toEqual([100, 180, 487]);
      expect(events).toEqual(["before auto-answer: 2"]);
    });

    it("does not answer a call which the user has declined", async () => {
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=2");
      await (sessions[0] as Invitation).reject();
      await pass(3000);
      expect(peer.statusCodes(invite)).toEqual([100, 180, 480]);
      expect(events).toEqual(["before auto-answer: 2"]);
    });

    it("does not answer when the application has cancelled the schedule", async () => {
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=2");
      (scheduled[0] as BroadSoft.AutoAnswerHandle).cancel();
      await pass(10000);
      expect(peer.statusCodes(invite)).toEqual([100, 180]);
    });
  });

  describe("a NOTIFY while the phone is ringing", () => {
    let invite: string;
    let call: SwitchCall;

    beforeEach(async () => {
      await startPhone();
    });

    async function ring(options: SwitchRequestOptions = {}): Promise<void> {
      invite = peer.invite({ body: "SDP OFFER", ...options });
      call = await peer.ringing(invite);
      await settle();
    }

    [
      ["talk", ""],
      ["talk", "talk"],
      ["talk", " TALK\r\n"],
      ["TALK;id=1", ""]
    ].forEach(([event, content]) => {
      it(`answers the call with Event: ${event} and the body ${JSON.stringify(content)}`, async () => {
        await ring();
        const notify = peer.notify(call, event, { body: content });
        expect(statusCode(await peer.finalResponse(invite))).toBe(200);
        await settle();
        expect(peer.statusCodes(notify)).toEqual([200]);
        expect(events).toEqual(["talk event: talk"]);
        expect(handled).toEqual([true]);
        expect(sessions[0].state).toBe(SessionState.Established);
      });
    });

    it("answers the call also after the application has sent a 183", async () => {
      await ring();
      await (sessions[0] as Invitation).progress({ statusCode: 183 });
      const notify = peer.notify(call, "talk");
      await peer.finalResponse(invite);
      expect(peer.statusCodes(invite)).toEqual([100, 180, 183, 200]);
      expect(peer.statusCodes(notify)).toEqual([200]);
    });

    it("answers the call also after a reliable provisional response", async () => {
      invite = peer.invite({ body: "SDP OFFER", headers: ["Require: 100rel"] });
      await settle();
      const progress = (sessions[0] as Invitation).progress();
      call = await peer.ringing(invite);
      const reliable = peer.received.filter((message) => header(message, "RSeq"))[0];
      const prack = peer.request(call, "PRACK", {
        headers: [`RAck: ${header(reliable, "RSeq")} ${header(invite, "CSeq")}`]
      });
      await progress;
      expect(peer.statusCodes(prack)).toEqual([200]);

      const notify = peer.notify(call, "talk");
      expect(statusCode(await peer.finalResponse(invite))).toBe(200);
      await settle();
      expect(peer.statusCodes(notify)).toEqual([200]);
      expect(events).toEqual(["talk event: talk"]);
    });

    it("tells the application of a mute, and does not answer", async () => {
      await ring();
      const notify = peer.notify(call, "talk", { body: "mute" });
      await settle();
      expect(peer.statusCodes(notify)).toEqual([200]);
      expect(peer.statusCodes(invite)).toEqual([100, 180]);
      expect(events).toEqual(["talk event: mute"]);
      expect(handled).toEqual([true]);
    });

    it("tells the application of a hold, and neither answers nor holds the call later", async () => {
      await ring();
      const notify = peer.notify(call, "hold");
      await settle();
      expect(peer.statusCodes(notify)).toEqual([200]);
      expect(peer.statusCodes(invite)).toEqual([100, 180]);
      expect(events).toEqual(["hold event: hold"]);
      await (sessions[0] as Invitation).accept();
      await settle();
      expect(peer.requests("INVITE")).toEqual([]);
    });

    [
      ["talk", "hold"],
      ["hold", "talk"],
      ["talk", "answer"]
    ].forEach(([event, content]) => {
      it(`does nothing with Event: ${event} and the body ${JSON.stringify(content)}`, async () => {
        await ring();
        const notify = peer.notify(call, event, { body: content });
        await settle();
        expect(peer.statusCodes(notify)).toEqual([200]);
        expect(peer.statusCodes(invite)).toEqual([100, 180]);
        expect(events).toEqual([]);
        expect(handled).toEqual([false]);
      });
    });

    it("takes a talk while the answer is under way, and answers once", async () => {
      const waiting: Array<() => void> = [];
      const original = phone.userAgent.configuration.sessionDescriptionHandlerFactory;
      phone.userAgent.configuration.sessionDescriptionHandlerFactory = (
        session,
        options
      ): SessionDescriptionHandler => {
        const handler = original(session, options);
        const getDescription = handler.getDescription.bind(handler);
        handler.getDescription = (...args): ReturnType<typeof getDescription> =>
          new Promise<void>((resolve) => waiting.push(resolve)).then(() => getDescription(...args));
        return handler;
      };
      await ring();
      const accepted = (sessions[0] as Invitation).accept();
      await settle();
      expect(sessions[0].state).toBe(SessionState.Establishing);
      const notify = peer.notify(call, "talk");
      await settle();
      expect(peer.statusCodes(notify)).toEqual([200]);
      expect(events).toEqual(["talk event: talk"]);
      expect(peer.statusCodes(invite)).toEqual([100, 180]);
      waiting.forEach((resolve) => resolve());
      await accepted;
      await settle();
      expect(peer.statusCodes(invite)).toEqual([100, 180, 200]);
    });

    it("is answered with 200 if the application has no delegate", async () => {
      await ring();
      sessions[0].delegate = undefined;
      const notify = peer.notify(call, "talk");
      await settle();
      expect(peer.statusCodes(notify)).toEqual([200]);
      expect(peer.statusCodes(invite)).toEqual([100, 180]);
    });

    it("is refused with 489 without an Event header", async () => {
      await ring();
      const notify = peer.notify(call, undefined);
      await settle();
      expect(peer.statusCodes(notify)).toEqual([489]);
    });

    // This is a fault, see https://github.com/rasonyang/SIP.js/issues/12. It has to be [200] when that is fixed.
    it("gets no response with another event", async () => {
      await ring();
      const notify = peer.notify(call, "presence");
      await settle(200);
      expect(peer.statusCodes(notify)).toEqual([]);
      expect(events).toEqual([]);
    });

    it("leaves the other requests in the early dialog to the defaults", async () => {
      await ring();
      const info = peer.request(call, "INFO");
      const message = peer.request(call, "MESSAGE");
      const bye = peer.request(call, "BYE");
      await settle();
      expect(peer.statusCodes(info)).toEqual([469]);
      expect(peer.statusCodes(message)).toEqual([200]);
      expect(peer.statusCodes(bye)).toEqual([200]);
    });
  });

  describe("a NOTIFY in an established call", () => {
    /** The media of the switch, a real peer connection, as the directions in the SDP are what matters here. */
    let media: RTCPeerConnection;
    let audioContext: AudioContext;

    /** An audio track without a microphone. */
    function audioStream(): MediaStream {
      return audioContext.createMediaStreamDestination().stream;
    }

    async function localSdp(): Promise<string> {
      await media.setLocalDescription();
      while (media.iceGatheringState !== "complete") {
        await settle(5);
      }
      return (media.localDescription as RTCSessionDescription).sdp;
    }

    beforeEach(async () => {
      audioContext = new AudioContext();
      media = new RTCPeerConnection();
      audioStream()
        .getTracks()
        .forEach((track) => media.addTrack(track));
      await startPhone({
        sessionDescriptionHandlerFactory: Web.defaultSessionDescriptionHandlerFactory(() =>
          Promise.resolve(audioStream())
        ),
        sessionDescriptionHandlerFactoryOptions: { iceGatheringTimeout: 500 }
      });
    });

    afterEach(async () => {
      media.close();
      await audioContext.close();
    });

    /** The switch calls the phone. */
    async function answeredCall(): Promise<SwitchCall> {
      const invite = peer.invite({ body: await localSdp() });
      await peer.ringing(invite);
      await settle();
      await (sessions[0] as Invitation).accept();
      const response = await peer.finalResponse(invite);
      await media.setRemoteDescription({ type: "answer", sdp: body(response) });
      return peer.call(invite, response);
    }

    /** The phone calls the switch. */
    async function placedCall(): Promise<SwitchCall> {
      const inviter = new Inviter(phone.userAgent, phone.uri.clone());
      sessions.push(inviter);
      onNotify(inviter);
      await inviter.invite();
      const invite = await peer.nextRequest("INVITE", 0);
      await media.setRemoteDescription({ type: "offer", sdp: body(invite) });
      peer.respond(invite, "200 OK", await localSdp(), "switch-placed");
      await peer.nextRequest("ACK", 0);
      return {
        callId: header(invite, "Call-ID"),
        switchTag: "switch-placed",
        phoneTag: header(invite, "From").split(";tag=")[1]
      };
    }

    const direction = (sdp: string): string =>
      (sdp.match(/^a=(sendrecv|sendonly|recvonly|inactive)/gm) || []).join(" ").replace(/a=/g, "");

    /** Accepts the re-INVITE number `index` of the phone, and returns the directions of the offer and the answer. */
    async function acceptReinvite(index: number): Promise<string> {
      const invite = await peer.nextRequest("INVITE", index);
      await media.setRemoteDescription({ type: "offer", sdp: body(invite) });
      const answer = await localSdp();
      const acks = peer.requests("ACK").length;
      peer.respond(invite, "200 OK", answer);
      await peer.nextRequest("ACK", acks);
      await settle();
      return `${direction(body(invite))} -> ${direction(answer)}`;
    }

    [
      { name: "answered", establish: answeredCall, first: 0 },
      { name: "placed", establish: placedCall, first: 1 }
    ].forEach(({ name, establish, first }) => {
      it(`holds and resumes a call which the phone has ${name}`, async () => {
        const call = await establish();

        const hold = peer.notify(call, "hold");
        expect(await acceptReinvite(first)).toBe("sendonly -> recvonly");
        expect(peer.statusCodes(hold)).toEqual([200]);

        const talk = peer.notify(call, "talk");
        expect(await acceptReinvite(first + 1)).toBe("sendrecv -> sendrecv");
        expect(peer.statusCodes(talk)).toEqual([200]);

        expect(events).toEqual(["hold event: hold", "talk event: talk"]);
        expect(handled).toEqual([true, true]);
        expect(peer.requests("INVITE").length).toBe(first + 2);
        expect(sessions[0].state).toBe(SessionState.Established);
      });

      // FreeSWITCH sends its own tag as the To tag, once the phone has sent a re-INVITE.
      it(`finds a call which the phone has ${name} when the To tag is the one of the switch`, async () => {
        const call = await establish();
        peer.notify(call, "hold");
        await acceptReinvite(first);

        const talk = peer.notify(call, "talk", { toTag: call.switchTag });
        expect(await acceptReinvite(first + 1)).toBe("sendrecv -> sendrecv");
        expect(peer.statusCodes(talk)).toEqual([200]);

        const hold = peer.notify(call, "HOLD;id=1", { toTag: call.switchTag });
        expect(await acceptReinvite(first + 2)).toBe("sendonly -> recvonly");
        expect(peer.statusCodes(hold)).toEqual([200]);
      });
    });

    it("sends no media during a hold, and sends again after a talk", async () => {
      const call = await answeredCall();
      const handler = sessions[0].sessionDescriptionHandler as Web.SessionDescriptionHandler;
      const sending = (): Array<boolean | undefined> =>
        (handler.peerConnection as RTCPeerConnection)
          .getSenders()
          .map((sender) => sender.getParameters().encodings[0].active);
      expect(sending()).toEqual([true]);
      peer.notify(call, "hold");
      await acceptReinvite(0);
      expect(sending()).toEqual([false]);
      peer.notify(call, "talk");
      await acceptReinvite(1);
      expect(sending()).toEqual([true]);
    });

    it("sends no re-INVITE for a mute or an unknown body", async () => {
      const call = await answeredCall();
      const notifies = [
        peer.notify(call, "talk", { body: "mute" }),
        peer.notify(call, "talk", { body: "answer" }),
        peer.notify(call, "hold", { body: "talk" })
      ];
      await settle(200);
      expect(notifies.map((notify) => peer.statusCodes(notify))).toEqual([[200], [200], [200]]);
      expect(events).toEqual(["talk event: mute"]);
      expect(handled).toEqual([true, false, false]);
      expect(peer.requests("INVITE")).toEqual([]);
    });

    it("leaves another event to the application", async () => {
      const call = await answeredCall();
      const notify = peer.notify(call, "presence");
      await settle();
      expect(peer.statusCodes(notify)).toEqual([200]);
      expect(events).toEqual(["other event: presence"]);
      expect(handled).toEqual([]);
    });

    it("refuses a request whose tags or Call-ID match no call, unless it is a talk or hold of the switch", async () => {
      const call = await answeredCall();
      const refused = [
        peer.notify(call, "presence", { toTag: call.switchTag }),
        peer.request(call, "INFO", { toTag: call.switchTag, headers: ["Event: talk"] }),
        peer.notify(call, "talk", { toTag: call.switchTag, callId: "another-call" }),
        peer.notify(call, "talk", { fromTag: "another-tag" })
      ];
      await settle();
      expect(refused.map((request) => peer.statusCodes(request))).toEqual([[481], [481], [481], [481]]);
      expect(events).toEqual([]);
    });

    it("refuses a talk with an unknown To tag when two calls have its Call-ID and From tag", async () => {
      const call = await answeredCall();
      const other = peer.invite({ callId: call.callId, fromTag: call.switchTag, body: await localSdp() });
      const second = await peer.ringing(other);
      await settle();
      expect(second.phoneTag).not.toBe(call.phoneTag);

      const talk = peer.notify(call, "talk", { toTag: call.switchTag });
      await settle();
      expect(peer.statusCodes(talk)).toEqual([481]);
      expect(events).toEqual([]);
    });
  });
});
