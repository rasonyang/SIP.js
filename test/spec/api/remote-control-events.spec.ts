import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BroadSoft, Invitation, SessionState, UserAgentOptions } from "../../../lib/index.js";
import { settle, SwitchCall, SwitchFake } from "../../support/api/switch-fake.js";
import { makeUserFake, UserFake } from "../../support/user-fake.js";

/** What the option decides is checked on the wire. The default is checked in the specs of the BroadSoft extension. */
describe("UserAgentOptions.remoteControlEvents", () => {
  let phone: UserFake;
  let peer: SwitchFake;
  let invitation: Invitation;
  /** The events which were passed to the application. */
  let events: Array<string | undefined>;

  async function startPhone(options: UserAgentOptions): Promise<void> {
    phone = await makeUserFake("bob", "example.com", "Bob", options);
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
  }

  async function ringingCall(): Promise<SwitchCall> {
    const call = await peer.ringing(peer.invite({ headers: ["Content-Type: application/sdp"], body: "SDP OFFER" }));
    await settle();
    return call;
  }

  async function establishedCall(): Promise<SwitchCall> {
    const call = await ringingCall();
    await invitation.accept();
    await settle();
    expect(invitation.state).toBe(SessionState.Established);
    return call;
  }

  /** Sends a NOTIFY for each event and returns the status codes of the responses. */
  async function notify(call: SwitchCall, names: Array<string>, toTag?: string): Promise<Array<Array<number>>> {
    const requests = names.map((name) => peer.notify(call, name, { toTag }));
    await settle();
    return requests.map((request) => peer.statusCodes(request));
  }

  beforeEach(() => {
    events = [];
  });

  afterEach(async () => {
    if (phone) {
      await phone.userAgent.stop();
    }
  });

  it("has the events of the BroadSoft extension as its default", async () => {
    await startPhone({});
    expect(phone.userAgent.configuration.remoteControlEvents).toStrictEqual(Object.values(BroadSoft.BroadSoftEvent));
    expect(phone.userAgent.userAgentCore.configuration.remoteControlEvents).toStrictEqual(["talk", "hold"]);
  });

  it("has the default also if it is undefined", async () => {
    await startPhone({ remoteControlEvents: undefined });
    expect(phone.userAgent.configuration.remoteControlEvents).toStrictEqual(["talk", "hold"]);
  });

  it("does not share the default between user agents", async () => {
    await startPhone({});
    phone.userAgent.configuration.remoteControlEvents.push("another");
    const other = await makeUserFake("alice", "example.com", "Alice");
    expect(other.userAgent.configuration.remoteControlEvents).toStrictEqual(["talk", "hold"]);
    await other.userAgent.stop();
  });

  it("replaces the default, for a NOTIFY while ringing", async () => {
    await startPhone({ remoteControlEvents: ["Answer-Now"] });
    const call = await ringingCall();
    expect(await notify(call, ["answer-now;id=1", "talk", "hold"])).toStrictEqual([[200], [200], [200]]);
    expect(events).toStrictEqual(["answer-now;id=1"]);
  });

  it("replaces the default, for a NOTIFY whose To tag matches no call", async () => {
    await startPhone({ remoteControlEvents: ["Answer-Now"] });
    const call = await establishedCall();
    expect(await notify(call, ["answer-now;id=1", "talk", "hold"], call.switchTag)).toStrictEqual([
      [200],
      [481],
      [481]
    ]);
    expect(events).toStrictEqual(["answer-now;id=1"]);
  });

  it("can be empty, and then an established call still gets each event whose tags match", async () => {
    await startPhone({ remoteControlEvents: [] });
    const call = await establishedCall();
    expect(await notify(call, ["talk", "hold"], call.switchTag)).toStrictEqual([[481], [481]]);
    expect(await notify(call, ["talk", "hold"])).toStrictEqual([[200], [200]]);
    expect(events).toStrictEqual(["talk", "hold"]);
  });
});
