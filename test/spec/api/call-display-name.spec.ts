import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Invitation, Inviter, InviterOptions, SessionState, Subscriber, UserAgent } from "../../../lib/api/index.js";
import { URI } from "../../../lib/index.js";
import { header, settle, SwitchCall, SwitchFake } from "../../support/api/switch-fake.js";
import { makeUserFake, UserFake } from "../../support/user-fake.js";

function uri(value: string): URI {
  const result = UserAgent.makeURI(value);
  if (!result) {
    throw new Error(`Not a URI: ${value}`);
  }
  return result;
}

const ALICE = '"Alice" <sip:alice@example.com>';

const tag = (value: string): string => /;tag=(.+)$/.exec(value)?.[1] ?? "";

interface Case {
  name: string;
  options: InviterOptions;
  /** From, without its tag, in every request of the call. */
  from: string;
}

const cases: Array<Case> = [
  { name: "anonymous", options: { anonymous: true }, from: '"Anonymous" <sip:anonymous@anonymous.invalid>' },
  {
    name: "from.displayName",
    options: { from: { displayName: "Sales" } },
    from: '"Sales" <sip:alice@example.com>'
  },
  { name: "an empty from.displayName", options: { from: { displayName: "" } }, from: "<sip:alice@example.com>" },
  // Controls: the name of the user agent stays.
  { name: "control: nothing", options: {}, from: ALICE },
  {
    name: "control: only from.uri",
    options: { from: { uri: uri("sip:sales@example.com") } },
    from: '"Alice" <sip:sales@example.com>'
  }
];

// https://github.com/rasonyang/SIP.js/issues/55
describe("The display names in the requests of a call", () => {
  let alice: UserFake;
  let peer: SwitchFake;

  /** Method and From, without its tag, of every request which Alice has sent. */
  const sent = (): Array<[string, string]> =>
    peer.received
      .filter((message) => !message.startsWith("SIP/2.0"))
      .map((message) => [message.split(" ")[0], header(message, "From").replace(/;tag=[^;]+$/, "")]);

  /** What `sent()` has to be. The order of the methods is part of it. */
  const all = (from: string, ...methods: Array<string>): Array<[string, string]> => methods.map((m) => [m, from]);

  beforeEach(async () => {
    alice = await makeUserFake("alice", "example.com", "Alice", {
      authorizationUsername: "user",
      authorizationPassword: "password"
    });
    peer = new SwitchFake(alice);
  });

  afterEach(() => alice.userAgent.stop());

  describe.each(cases)("$name", ({ options, from }) => {
    let inviter: Inviter;
    let invite: string;
    let call: SwitchCall;

    beforeEach(async () => {
      inviter = new Inviter(alice.userAgent, uri("sip:bob@example.com"), options);
      await inviter.invite();
      invite = await peer.nextRequest("INVITE", 0);
      call = { callId: header(invite, "Call-ID"), switchTag: "peer", phoneTag: tag(header(invite, "From")) };
    });

    async function answer(): Promise<void> {
      peer.respond(invite, "200 OK", "SDP ANSWER", "peer");
      await expect.poll(() => inviter.state).toBe(SessionState.Established);
      await settle();
    }

    it("the ACK for a 2xx and the BYE", async () => {
      await answer();
      await inviter.bye();
      await settle();
      expect(sent()).toStrictEqual(all(from, "INVITE", "ACK", "BYE"));
    });

    it("PRACK", async () => {
      peer.respond(invite, "183 Session Progress", "SDP ANSWER", "peer", ["Require: 100rel", "RSeq: 1"]);
      await peer.nextRequest("PRACK", 0);
      expect(sent()).toStrictEqual(all(from, "INVITE", "PRACK"));
    });

    it("INFO, MESSAGE and REFER", async () => {
      await answer();
      await inviter.info({
        requestOptions: { body: { contentDisposition: "render", contentType: "a/b", content: "" } }
      });
      await inviter.message();
      await inviter.refer(uri("sip:carol@example.com"));
      await settle();
      expect(sent()).toStrictEqual(all(from, "INVITE", "ACK", "INFO", "MESSAGE", "REFER"));
    });

    it("re-INVITE, the one with credentials after a 401, and their ACKs", async () => {
      await answer();
      await inviter.invite();
      const first = await peer.nextRequest("INVITE", 1);
      peer.respond(first, "401 Unauthorized", "", "", ['WWW-Authenticate: Digest realm="example.com", nonce="1"']);
      const second = await peer.nextRequest("INVITE", 2);
      expect(header(second, "Authorization")).toMatch(/^Digest /);
      peer.respond(second, "200 OK", "SDP ANSWER");
      await settle();
      expect(sent()).toStrictEqual(all(from, "INVITE", "ACK", "INVITE", "ACK", "INVITE", "ACK"));
    });

    it("CANCEL has From and To of the INVITE", async () => {
      peer.respond(invite, "180 Ringing", "", "peer");
      await settle();
      await inviter.cancel();
      const cancel = await peer.nextRequest("CANCEL", 0);
      expect(sent()).toStrictEqual(all(from, "INVITE", "CANCEL"));
      expect([header(cancel, "From"), header(cancel, "To")]).toStrictEqual([
        header(invite, "From"),
        header(invite, "To")
      ]);
    });

    it("CANCEL of the INVITE with credentials after a 407, and the ACK for the 487", async () => {
      peer.respond(invite, "407 Proxy Auth", "", "x", ['Proxy-Authenticate: Digest realm="example.com", nonce="1"']);
      const second = await peer.nextRequest("INVITE", 1);
      peer.respond(second, "180 Ringing", "", "peer");
      await settle();
      await inviter.cancel();
      peer.respond(second, "487 Request Terminated", "", "peer");
      const cancel = await peer.nextRequest("CANCEL", 0);
      await settle();
      expect(sent()).toStrictEqual(all(from, "INVITE", "ACK", "INVITE", "CANCEL", "ACK"));
      expect([header(cancel, "From"), header(cancel, "To")]).toStrictEqual([
        header(second, "From"),
        header(second, "To")
      ]);
    });

    it("two forks answer, and the second one gets its ACK and BYE", async () => {
      peer.respond(invite, "180 Ringing", "", "fork-1");
      peer.respond(invite, "180 Ringing", "", "fork-2");
      peer.respond(invite, "200 OK", "SDP ANSWER", "fork-1");
      await expect.poll(() => inviter.state).toBe(SessionState.Established);
      peer.respond(invite, "200 OK", "SDP ANSWER", "fork-2");
      const bye = await peer.nextRequest("BYE", 0);
      expect(header(bye, "To")).toMatch(/;tag=fork-2$/);
      expect(sent()).toStrictEqual(all(from, "INVITE", "ACK", "ACK", "BYE"));
    });

    it("the NOTIFY about a REFER of the peer", async () => {
      await answer();
      peer.request(call, "REFER", { headers: ["Refer-To: <sip:carol@example.com>"] });
      const second = await peer.nextRequest("INVITE", 1);
      peer.respond(second, "200 OK", "SDP ANSWER", "carol");
      await peer.nextRequest("NOTIFY", 0);
      await settle();
      expect(sent().filter(([method]) => method === "NOTIFY")).toStrictEqual(all(from, "NOTIFY"));
      expect(sent().map(([, value]) => value)).toStrictEqual(sent().map(() => from));
    });
  });

  it("CANCEL has the name in To", async () => {
    const inviter = new Inviter(alice.userAgent, uri("sip:bob@example.com"), { to: { displayName: "Bob" } });
    await inviter.invite();
    const invite = await peer.nextRequest("INVITE", 0);
    peer.respond(invite, "180 Ringing", "", "peer");
    await settle();
    await inviter.cancel();
    const cancel = await peer.nextRequest("CANCEL", 0);
    expect(header(invite, "To")).toBe('"Bob" <sip:bob@example.com>');
    expect(header(cancel, "To")).toBe('"Bob" <sip:bob@example.com>');
  });

  it.each([
    { name: "no name", to: "To: <" },
    { name: "a name of its own", to: 'To: "Somebody" <' }
  ])("control: a call of the peer, with $name in To, keeps the name of the user agent", async ({ to }) => {
    const deliver = alice.transport.receive.bind(alice.transport);
    alice.transport.receive = (message): void =>
      deliver(message.startsWith("INVITE ") ? message.replace("To: <", to) : message);
    let invitation: Invitation | undefined;
    alice.userAgent.delegate = { onInvite: (incoming): void => void (invitation = incoming) };
    await peer.ringing(peer.invite({ body: "SDP OFFER" }));
    await invitation?.accept();
    await settle();
    await invitation?.info();
    await invitation?.invite();
    const reinvite = await peer.nextRequest("INVITE", 0);
    peer.respond(reinvite, "200 OK", "SDP ANSWER");
    await settle();
    await invitation?.bye();
    await settle();
    expect(sent()).toStrictEqual(all(ALICE, "INFO", "INVITE", "ACK", "BYE"));
  });

  it("control: a subscription keeps the name of the user agent", async () => {
    const subscriber = new Subscriber(alice.userAgent, uri("sip:bob@example.com"), "presence");
    await subscriber.subscribe();
    const subscribe = await peer.nextRequest("SUBSCRIBE", 0);
    peer.respond(subscribe, "200 OK", "", "peer", ["Expires: 3600"]);
    peer.notify(
      { callId: header(subscribe, "Call-ID"), switchTag: "peer", phoneTag: tag(header(subscribe, "From")) },
      "presence"
    );
    await settle();
    await subscriber.unsubscribe();
    await peer.nextRequest("SUBSCRIBE", 1);
    expect(sent()).toStrictEqual(all(ALICE, "SUBSCRIBE", "SUBSCRIBE"));
  });
});
