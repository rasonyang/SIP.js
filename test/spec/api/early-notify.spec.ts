import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Invitation, SessionDescriptionHandler, SessionState } from "../../../lib/index.js";
import { header, settle, SwitchCall, SwitchFake } from "../../support/api/switch-fake.js";
import { makeUserFake, UserFake } from "../../support/user-fake.js";

/** Raw SIP messages to a whole user agent, see https://github.com/rasonyang/SIP.js/issues/12. */
describe("a NOTIFY in the dialog of an incoming call", () => {
  let phone: UserFake;
  let peer: SwitchFake;
  let invitation: Invitation;
  /** The events which were passed to the application. */
  let events: Array<string | undefined>;
  let invite: string;
  let call: SwitchCall;

  beforeEach(async () => {
    events = [];
    phone = await makeUserFake("bob", "example.com", "Bob");
    phone.userAgent.delegate = {
      onInvite: (incoming: Invitation): void => {
        invitation = incoming;
        invitation.delegate = {
          onNotify: (notification): void => {
            events.push(notification.request.getHeader("event"));
            notification.accept();
          }
        };
      }
    };
    peer = new SwitchFake(phone);
  });

  afterEach(async () => {
    await phone.userAgent.stop();
  });

  async function ring(): Promise<void> {
    invite = peer.invite({ body: "SDP OFFER" });
    call = await peer.ringing(invite);
    await settle();
    expect(invitation.state).toBe(SessionState.Initial);
  }

  /** Accepts the call, and holds the answer back until the returned function is called. */
  async function answerSlowly(): Promise<() => Promise<void>> {
    const waiting: Array<() => void> = [];
    const original = phone.userAgent.configuration.sessionDescriptionHandlerFactory;
    phone.userAgent.configuration.sessionDescriptionHandlerFactory = (session, options): SessionDescriptionHandler => {
      const handler = original(session, options);
      const getDescription = handler.getDescription.bind(handler);
      handler.getDescription = (...args): ReturnType<typeof getDescription> =>
        new Promise<void>((resolve) => waiting.push(resolve)).then(() => getDescription(...args));
      return handler;
    };
    const accepted = invitation.accept();
    await settle();
    expect(invitation.state).toBe(SessionState.Establishing);
    return async () => {
      waiting.forEach((resolve) => resolve());
      await accepted;
      await settle();
    };
  }

  /** Sends a NOTIFY and returns the status codes of the responses. */
  async function notify(event: string | undefined): Promise<Array<number>> {
    const request = peer.notify(call, event);
    await settle();
    return peer.statusCodes(request);
  }

  [SessionState.Initial, SessionState.Establishing].forEach((state) => {
    describe(`while the session is ${state}`, () => {
      let finish: () => Promise<void>;

      beforeEach(async () => {
        await ring();
        finish = state === SessionState.Establishing ? await answerSlowly() : (): Promise<void> => invitation.accept();
      });

      ["presence", "refer", "message-summary;id=1"].forEach((event) => {
        it(`is accepted with Event: ${event}, the application is not told, and the call can be answered`, async () => {
          expect(await notify(event)).toStrictEqual([200]);
          expect(events).toStrictEqual([]);
          expect(invitation.state).toBe(state);
          expect(peer.statusCodes(invite)).toStrictEqual([100, 180]);
          await finish();
          expect(peer.statusCodes(invite)).toStrictEqual([100, 180, 200]);
          expect(invitation.state).toBe(SessionState.Established);
        });
      });

      it("is accepted if the application has no delegate", async () => {
        invitation.delegate = undefined;
        expect(await notify("presence")).toStrictEqual([200]);
      });

      it("control: is given to the application with Event: talk and hold", async () => {
        expect(await notify("talk")).toStrictEqual([200]);
        expect(await notify("hold")).toStrictEqual([200]);
        expect(events).toStrictEqual(["talk", "hold"]);
      });

      it("control: is refused with 489 without an Event header", async () => {
        expect(await notify(undefined)).toStrictEqual([489]);
        expect(events).toStrictEqual([]);
      });
    });
  });

  it("is accepted after a reliable provisional response, before and after its PRACK", async () => {
    invite = peer.invite({ body: "SDP OFFER", headers: ["Require: 100rel"] });
    await settle();
    const progress = invitation.progress();
    call = await peer.ringing(invite);
    expect(invitation.state).toBe(SessionState.Initial);
    expect(await notify("presence")).toStrictEqual([200]);

    const reliable = peer.received.filter((message) => header(message, "RSeq"))[0];
    peer.request(call, "PRACK", { headers: [`RAck: ${header(reliable, "RSeq")} ${header(invite, "CSeq")}`] });
    await progress;
    expect(invitation.state).toBe(SessionState.Initial);
    expect(await notify("presence")).toStrictEqual([200]);
    expect(events).toStrictEqual([]);
  });

  it("is accepted while the answer waits for the PRACK", async () => {
    invite = peer.invite({ body: "SDP OFFER", headers: ["Require: 100rel"] });
    await settle();
    const progress = invitation.progress();
    call = await peer.ringing(invite);
    const accepted = invitation.accept();
    await settle();
    expect(invitation.state).toBe(SessionState.Establishing);
    expect(await notify("presence")).toStrictEqual([200]);
    expect(events).toStrictEqual([]);

    const reliable = peer.received.filter((message) => header(message, "RSeq"))[0];
    peer.request(call, "PRACK", { headers: [`RAck: ${header(reliable, "RSeq")} ${header(invite, "CSeq")}`] });
    await Promise.all([progress, accepted]);
    expect(invitation.state).toBe(SessionState.Established);
  });

  it("control: is given to the application with another event once the call is established", async () => {
    await ring();
    await invitation.accept();
    await settle();
    expect(invitation.state).toBe(SessionState.Established);
    expect(await notify("presence")).toStrictEqual([200]);
    expect(events).toStrictEqual(["presence"]);
  });

  // The dialog is still there until the peer has acknowledged the final response, which it only does where a test says so.
  const ends: Array<[string, () => unknown]> = [
    ["declined", (): unknown => invitation.reject()],
    ["cancelled", (): unknown => peer.cancel(invite)]
  ];
  ends.forEach(([name, end]) => {
    describe(`once the call is ${name}`, () => {
      async function endCall(): Promise<void> {
        await end();
        await settle();
        expect(invitation.state).toBe(SessionState.Terminated);
      }

      async function expectRefused(): Promise<void> {
        for (const event of ["presence", "talk", "hold"]) {
          expect(await notify(event), event).toStrictEqual([481]);
        }
        expect(events).toStrictEqual([]);
      }

      it("is refused with 481 before the ACK, and the application is not told", async () => {
        await ring();
        await endCall();
        await expectRefused();
      });

      it("control: is refused with 481 after the ACK, and the application is not told", async () => {
        await ring();
        await endCall();
        await peer.acknowledge(invite);
        await settle();
        await expectRefused();
      });

      it("is refused with 481 if the answer was under way", async () => {
        await ring();
        await answerSlowly();
        await endCall();
        await expectRefused();
      });

      it("is refused with 481 if a reliable provisional response still waits for its PRACK", async () => {
        invite = peer.invite({ body: "SDP OFFER", headers: ["Require: 100rel"] });
        await settle();
        invitation.progress().catch(() => undefined);
        call = await peer.ringing(invite);
        await endCall();
        await expectRefused();
      });

      // FreeSWITCH sends it after a hold. The core assigns it to the call by its Call-ID.
      it("is refused with 481 if the To tag of the talk is that of the From", async () => {
        await ring();
        await endCall();
        const request = peer.notify(call, "talk", { toTag: call.switchTag });
        await settle();
        expect(peer.statusCodes(request)).toStrictEqual([481]);
        expect(events).toStrictEqual([]);
      });
    });
  });
});
