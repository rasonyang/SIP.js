import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BroadSoft, Invitation, Session, SessionDescriptionHandler, SessionState } from "../../../../lib/index.js";
import {
  header,
  settle,
  statusCode,
  SwitchCall,
  SwitchFake,
  SwitchRequestOptions
} from "../../../support/api/switch-fake.js";
import { startPhone } from "../../../support/extensions/broadsoft/phone.js";
import { UserFake } from "../../../support/user-fake.js";

/**
 * What the BroadSoft extension does, seen from the wire: a switch sends SIP messages as text to a phone, which is the
 * whole library with an application like the one in the README of the extension, and the messages the phone sends are
 * checked. Only the public API is used, so that these specs hold however the extension is built inside.
 *
 * The ones for an established call need WebRTC, so they are in sip-messages-media.spec.ts.
 */
describe("BroadSoft SIP messages", () => {
  let phone: UserFake;
  let peer: SwitchFake;
  let sessions: Array<Session>;
  let events: Array<string>;
  let handled: Array<boolean>;
  let autoAnswer: BroadSoft.AutoAnswerOptions;
  let scheduled: Array<BroadSoft.AutoAnswerHandle | false>;

  afterEach(async () => {
    await phone.userAgent.stop();
  });

  describe("auto-answer", () => {
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
      ({ phone, peer, sessions, events, handled, autoAnswer, scheduled } = await startPhone());
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function pass(ms: number): Promise<void> {
      vi.advanceTimersByTime(ms);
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
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180, 200]);
      expect(events).toStrictEqual(["before auto-answer: 0", "after auto-answer"]);
      expect(sessions[0].state).toBe(SessionState.Established);
    });

    it("answers after the delay, and not before", async () => {
      const invite = await ringing("Call-Info: <sip:switch.example.com>;Answer-After=2");
      await pass(1999);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
      expect(events).toStrictEqual(["before auto-answer: 2"]);
      await pass(1);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180, 200]);
      expect(events).toStrictEqual(["before auto-answer: 2", "after auto-answer"]);
    });

    it("takes the first Call-Info header which has the parameter", async () => {
      const invite = await ringing(
        "Call-Info: <http://example.com/bob.jpg>; purpose=icon",
        "Call-Info: <sip:switch.example.com>; answer-after=1",
        "Call-Info: <sip:switch.example.com>; answer-after=5"
      );
      await pass(1000);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180, 200]);
    });

    it("takes the delay of the application if it has set one", async () => {
      autoAnswer.delayOverride = 3;
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=0");
      await pass(2999);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
      await pass(1);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180, 200]);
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
        expect(scheduled).toStrictEqual([false]);
        expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
        expect(events).toStrictEqual([]);
      });
    });

    it("keeps ringing if the application has not enabled it", async () => {
      autoAnswer.enabled = false;
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=0");
      await pass(10000);
      expect(scheduled).toStrictEqual([false]);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
    });

    it("does not answer a call which the switch has cancelled", async () => {
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=2");
      await pass(1000);
      const cancel = peer.cancel(invite);
      await pass(10000);
      expect(peer.statusCodes(cancel)).toStrictEqual([200]);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180, 487]);
      expect(events).toStrictEqual(["before auto-answer: 2"]);
    });

    it("does not answer a call which the user has declined", async () => {
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=2");
      await (sessions[0] as Invitation).reject();
      await pass(3000);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180, 480]);
      expect(events).toStrictEqual(["before auto-answer: 2"]);
    });

    it("does not answer when the application has cancelled the schedule", async () => {
      const invite = await ringing("Call-Info: <sip:switch.example.com>; answer-after=2");
      (scheduled[0] as BroadSoft.AutoAnswerHandle).cancel();
      await pass(10000);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
    });
  });

  describe("a NOTIFY while the phone is ringing", () => {
    let invite: string;
    let call: SwitchCall;

    beforeEach(async () => {
      ({ phone, peer, sessions, events, handled, autoAnswer, scheduled } = await startPhone());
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
        expect(peer.statusCodes(notify)).toStrictEqual([200]);
        expect(events).toStrictEqual(["talk event: talk"]);
        expect(handled).toStrictEqual([true]);
        expect(sessions[0].state).toBe(SessionState.Established);
      });
    });

    it("answers the call also after the application has sent a 183", async () => {
      await ring();
      await (sessions[0] as Invitation).progress({ statusCode: 183 });
      const notify = peer.notify(call, "talk");
      await peer.finalResponse(invite);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180, 183, 200]);
      expect(peer.statusCodes(notify)).toStrictEqual([200]);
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
      expect(peer.statusCodes(prack)).toStrictEqual([200]);

      const notify = peer.notify(call, "talk");
      expect(statusCode(await peer.finalResponse(invite))).toBe(200);
      await settle();
      expect(peer.statusCodes(notify)).toStrictEqual([200]);
      expect(events).toStrictEqual(["talk event: talk"]);
    });

    it("tells the application of a mute, and does not answer", async () => {
      await ring();
      const notify = peer.notify(call, "talk", { body: "mute" });
      await settle();
      expect(peer.statusCodes(notify)).toStrictEqual([200]);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
      expect(events).toStrictEqual(["talk event: mute"]);
      expect(handled).toStrictEqual([true]);
    });

    it("tells the application of a hold, and neither answers nor holds the call later", async () => {
      await ring();
      const notify = peer.notify(call, "hold");
      await settle();
      expect(peer.statusCodes(notify)).toStrictEqual([200]);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
      expect(events).toStrictEqual(["hold event: hold"]);
      await (sessions[0] as Invitation).accept();
      await settle();
      expect(peer.requests("INVITE")).toStrictEqual([]);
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
        expect(peer.statusCodes(notify)).toStrictEqual([200]);
        expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
        expect(events).toStrictEqual([]);
        expect(handled).toStrictEqual([false]);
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
      expect(peer.statusCodes(notify)).toStrictEqual([200]);
      expect(events).toStrictEqual(["talk event: talk"]);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
      waiting.forEach((resolve) => resolve());
      await accepted;
      await settle();
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180, 200]);
    });

    it("is answered with 200 if the application has no delegate", async () => {
      await ring();
      sessions[0].delegate = undefined;
      const notify = peer.notify(call, "talk");
      await settle();
      expect(peer.statusCodes(notify)).toStrictEqual([200]);
      expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
    });

    it("is refused with 489 without an Event header", async () => {
      await ring();
      const notify = peer.notify(call, undefined);
      await settle();
      expect(peer.statusCodes(notify)).toStrictEqual([489]);
    });

    it("is answered with 200 with another event, and the application is not told", async () => {
      await ring();
      const notify = peer.notify(call, "presence");
      await settle(200);
      expect(peer.statusCodes(notify)).toStrictEqual([200]);
      expect(events).toStrictEqual([]);
    });

    it("leaves the other requests in the early dialog to the defaults", async () => {
      await ring();
      const info = peer.request(call, "INFO");
      const message = peer.request(call, "MESSAGE");
      const bye = peer.request(call, "BYE");
      await settle();
      expect(peer.statusCodes(info)).toStrictEqual([469]);
      expect(peer.statusCodes(message)).toStrictEqual([200]);
      expect(peer.statusCodes(bye)).toStrictEqual([200]);
    });
  });
});
