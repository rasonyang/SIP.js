import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Invitation, Inviter, InviterOptions, Session, SessionState, SIPExtension, URI } from "../../../lib/index.js";
import { SessionManager } from "../../../lib/platform/web/index.js";
import { header, settle, SwitchCall, SwitchFake } from "../../support/api/switch-fake.js";
import { TransportFake } from "../../support/api/transport-fake.js";
import { makeMockSessionDescriptionHandlerFactory } from "../../support/session-description-handler-mock.js";
import { makeUserFake, UserFake } from "../../support/user-fake.js";

const BOB = new URI("sip", "bob", "example.com");
const CAROL = "Refer-To: <sip:carol@example.com?Replaces=first%3Bto-tag%3D1%3Bfrom-tag%3D2>";
const CAROL_REPLACES = "first;to-tag=1;from-tag=2";
const DAVE = "Refer-To: <sip:dave@example.com>";

/** The values of all headers with the name. */
function values(message: string, name: string): Array<string> {
  return message
    .split("\r\n\r\n")[0]
    .split("\r\n")
    .filter((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`))
    .map((line) => line.slice(name.length + 1).trim());
}

/** How often the INVITE has what must be there once, and what it has from a REFER. */
function summary(invite: string): Record<string, unknown> {
  return {
    to: header(invite, "To"),
    contact: values(invite, "Contact").length,
    allow: values(invite, "Allow").length,
    referredBy: values(invite, "Referred-By"),
    replaces: values(invite, "Replaces")
  };
}

function expected(name: string, referredBy: Array<string>, replaces: Array<string>): Record<string, unknown> {
  return { to: `<sip:${name}@example.com>`, contact: 1, allow: 1, referredBy, replaces };
}

const toCarol = expected("carol", ["<sip:first@example.com>"], [CAROL_REPLACES]);
const toDave = expected("dave", ["<sip:second@example.com>"], []);

// Those with "control" in the title passed before #56 was fixed, too.
describe("the INVITE after a REFER", () => {
  let phone: UserFake;
  let peer: SwitchFake;
  let session: Session;
  let call: SwitchCall;

  async function setUp(options = {}): Promise<void> {
    phone = await makeUserFake("alice", "example.com", "Alice", options);
    peer = new SwitchFake(phone);
  }

  beforeEach(() => setUp());
  afterEach(() => phone.userAgent.stop());

  /** The place of the peer in a call of the phone. */
  function callOf(invite: string, switchTag: string): SwitchCall {
    return { callId: header(invite, "Call-ID"), switchTag, phoneTag: header(invite, "From").split(";tag=")[1] };
  }

  /** The phone calls and is answered. */
  async function place(options?: InviterOptions): Promise<string> {
    const inviter = new Inviter(phone.userAgent, BOB, options);
    session = inviter;
    await inviter.invite();
    const invite = await peer.nextRequest("INVITE", 0);
    peer.respond(invite, "200 OK", "SDP ANSWER", "peer");
    await expect.poll(() => inviter.state).toBe(SessionState.Established);
    call = callOf(invite, "peer");
    return invite;
  }

  /** The phone is called and answers. */
  async function receive(delegate?: Session["delegate"]): Promise<void> {
    phone.userAgent.delegate = {
      onInvite: (invitation: Invitation): void => {
        session = invitation;
        invitation.delegate = delegate;
        invitation.accept();
      }
    };
    const invite = peer.invite({ body: "SDP OFFER" });
    call = peer.call(invite, await peer.finalResponse(invite));
    await expect.poll(() => session.state).toBe(SessionState.Established);
  }

  /** The peer sends a REFER. Resolves with the INVITE number `index` of the phone. */
  async function refer(index: number, referTo: string, referredBy: string, within = call): Promise<string> {
    peer.request(within, "REFER", { headers: [referTo, `Referred-By: <sip:${referredBy}@example.com>`] });
    const invite = await peer.nextRequest("INVITE", index);
    await settle();
    expect(peer.requests("INVITE").length).toBe(index + 1);
    return invite;
  }

  /** Both REFERs in the same call. The first transfer fails. */
  async function referTwice(first = 1): Promise<Array<string>> {
    const carol = await refer(first, CAROL, "first");
    peer.respond(carol, "486 Busy Here", "", "carol");
    await settle();
    return [carol, await refer(first + 1, DAVE, "second")];
  }

  describe("no delegate, a call of the phone", () => {
    it("the first REFER", async () => {
      await place();
      expect(summary(await refer(1, CAROL, "first"))).toStrictEqual(toCarol);
    });

    it("the second REFER", async () => {
      await place();
      const [, dave] = await referTwice();
      expect(summary(dave)).toStrictEqual(toDave);
    });

    it("anonymous: P-Preferred-Identity, Privacy and From too, in both", async () => {
      const first = await place({ anonymous: true });
      for (const invite of [first, ...(await referTwice())]) {
        expect(values(invite, "P-Preferred-Identity")).toStrictEqual(["sip:alice@example.com"]);
        expect(values(invite, "Privacy")).toStrictEqual(["id"]);
        expect(values(invite, "Contact").length).toBe(1);
        expect(header(invite, "From")).toMatch(/^"Anonymous" <sip:anonymous@anonymous\.invalid>;tag=/);
      }
    });

    it("the user agent requires 100rel and replaces: one Require for each", async () => {
      await phone.userAgent.stop();
      await setUp({ sipExtension100rel: SIPExtension.Required, sipExtensionReplaces: SIPExtension.Required });
      const first = await place();
      for (const invite of [first, ...(await referTwice())]) {
        expect(values(invite, "Require")).toStrictEqual(["100rel", "replaces"]);
      }
    });

    it("the extraHeaders of the application go on, once each, and its array is not changed", async () => {
      const extraHeaders = ["X-One: 1", "Privacy: header"]; // the constructor adds a Privacy only to an anonymous call
      const first = await place({ extraHeaders });
      for (const invite of [first, ...(await referTwice())]) {
        expect([values(invite, "X-One"), values(invite, "Privacy")]).toStrictEqual([["1"], ["header"]]);
        expect(values(invite, "Contact").length).toBe(1);
      }
      expect(extraHeaders).toStrictEqual(["X-One: 1", "Privacy: header"]);
    });

    it("control: what the application changes in its options later does not go on", async () => {
      const options: InviterOptions = { extraHeaders: ["X-One: 1"] };
      await place(options);
      options.extraHeaders?.push("X-Late: 1");
      options.anonymous = true;
      const carol = await refer(1, CAROL, "first");
      expect([values(carol, "X-One"), values(carol, "X-Late")]).toStrictEqual([["1"], []]);
      expect(header(carol, "From")).toMatch(/^"Alice" <sip:alice@example\.com>;tag=/);
    });
  });

  describe("a REFER on the call which the first REFER made", () => {
    /** Carol answers, and refers the phone to Dave. */
    async function carolRefers(first: number): Promise<string> {
      const carol = await refer(first, CAROL, "first");
      expect(summary(carol)).toStrictEqual(toCarol);
      peer.respond(carol, "200 OK", "SDP ANSWER", "carol");
      await settle();
      return refer(first + 1, DAVE, "second", callOf(carol, "carol"));
    }

    it("no delegate, a call of the phone", async () => {
      await place({ extraHeaders: ["X-One: 1"] });
      const dave = await carolRefers(1);
      expect(summary(dave)).toStrictEqual(toDave);
      expect(values(dave, "X-One")).toStrictEqual(["1"]);
    });

    it("no delegate, an incoming call", async () => {
      await receive();
      expect(summary(await carolRefers(0))).toStrictEqual(toDave);
    });

    it("the application makes the first Inviter with makeInviter(), which then has no delegate", async () => {
      const options: InviterOptions = { extraHeaders: ["X-One: 1"] };
      await receive({
        onRefer: (referral): void => {
          referral.accept().then(() => referral.makeInviter(options).invite());
        }
      });
      const dave = await carolRefers(0);
      expect(summary(dave)).toStrictEqual(toDave);
      expect(values(dave, "X-One")).toStrictEqual(["1"]);
    });
  });

  describe("makeInviter()", () => {
    it("does not change the options it gets, and takes frozen ones", async () => {
      const options: InviterOptions = Object.freeze({ extraHeaders: Object.freeze(["X-One: 1"]) as Array<string> });
      const errors: Array<unknown> = [];
      await receive({
        onRefer: (referral): void => {
          referral
            .accept()
            .then(() => referral.makeInviter(options).invite())
            .catch((error) => errors.push(error));
        }
      });
      peer.request(call, "REFER", { headers: [CAROL, "Referred-By: <sip:first@example.com>"] });
      await settle();
      expect(errors).toStrictEqual([]);
      expect(options).toStrictEqual({ extraHeaders: ["X-One: 1"] });
      expect(summary(peer.requests("INVITE")[0])).toStrictEqual(toCarol);
    });

    it("the application passes the same options object for both REFERs", async () => {
      const options: InviterOptions = { extraHeaders: ["X-One: 1"] };
      await receive({
        onRefer: (referral): void => {
          referral.accept().then(() => referral.makeInviter(options).invite());
        }
      });
      const [carol, dave] = await referTwice(0);
      expect([summary(carol), summary(dave)]).toStrictEqual([toCarol, toDave]);
      expect([values(carol, "X-One"), values(dave, "X-One")]).toStrictEqual([["1"], ["1"]]);
      expect(options).toStrictEqual({ extraHeaders: ["X-One: 1"] });
    });

    it("control: a second call of it returns the same Inviter", async () => {
      const inviters: Array<Inviter> = [];
      await receive({
        onRefer: (referral): void => {
          referral.accept();
          inviters.push(referral.makeInviter({ extraHeaders: ["X-One: 1"] }), referral.makeInviter());
          inviters[0].invite();
        }
      });
      expect(values(await refer(0, CAROL, "first"), "X-One")).toStrictEqual(["1"]);
      expect(inviters[1]).toBe(inviters[0]);
    });
  });

  it("control: no delegate, an incoming call, both REFERs", async () => {
    await receive();
    const [carol, dave] = await referTwice(0);
    expect([summary(carol), summary(dave)]).toStrictEqual([toCarol, toDave]);
  });

  describe("SessionManager", () => {
    let manager: SessionManager;

    beforeEach(async () => {
      vi.stubGlobal("window", new EventTarget()); // for "online", all it needs of a browser here
      manager = new SessionManager("wss://example.com", {
        aor: "sip:alice@example.com",
        userAgentOptions: {
          transportConstructor: TransportFake,
          sessionDescriptionHandlerFactory: makeMockSessionDescriptionHandlerFactory("Alice")
        }
      });
      manager.delegate = {
        onCallReceived: (incoming): void => {
          session = incoming;
          manager.answer(incoming);
        }
      };
      await manager.connect();
      peer = new SwitchFake({
        transport: manager.userAgent.transport as TransportFake,
        uri: new URI("sip", "alice", "example.com"),
        userAgent: manager.userAgent
      });
    });

    afterEach(async () => {
      await manager.disconnect();
      vi.unstubAllGlobals();
    });

    async function receiveCall(): Promise<void> {
      const invite = peer.invite({ body: "SDP OFFER" });
      call = peer.call(invite, await peer.finalResponse(invite));
      await expect.poll(() => session.state).toBe(SessionState.Established);
    }

    it("an incoming call, both REFERs", async () => {
      await receiveCall();
      const [carol, dave] = await referTwice(0);
      expect([summary(carol), summary(dave)]).toStrictEqual([toCarol, toDave]);
    });

    it("a call of the phone with options, both REFERs", async () => {
      const options: InviterOptions = { extraHeaders: ["X-One: 1"] };
      const inviter = await manager.call("sip:bob@example.com", options);
      const invite = await peer.nextRequest("INVITE", 0);
      peer.respond(invite, "200 OK", "SDP ANSWER", "peer");
      await expect.poll(() => inviter.state).toBe(SessionState.Established);
      call = callOf(invite, "peer");
      const [carol, dave] = await referTwice();
      expect([summary(carol), summary(dave)]).toStrictEqual([toCarol, toDave]);
      expect([values(carol, "X-One"), values(dave, "X-One")]).toStrictEqual([["1"], ["1"]]);
      expect(options.extraHeaders).toStrictEqual(["X-One: 1"]);
    });

    it("a REFER on the call which the first REFER made", async () => {
      await receiveCall();
      const carol = await refer(0, CAROL, "first");
      peer.respond(carol, "200 OK", "SDP ANSWER", "carol");
      await settle();
      expect(summary(await refer(1, DAVE, "second", callOf(carol, "carol")))).toStrictEqual(toDave);
    });
  });
});
