import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Inviter,
  Messager,
  Publisher,
  Registerer,
  RequestParty,
  SessionState,
  UserAgent
} from "../../../lib/api/index.js";
import { URI } from "../../../lib/index.js";
import { header, SwitchFake } from "../../support/api/switch-fake.js";
import { makeUserFake, UserFake } from "../../support/user-fake.js";

/** What the application wants in the two headers. */
interface Wish {
  fromUri?: string;
  fromName?: string;
  toUri?: string;
  toName?: string;
}

function uri(value: string): URI {
  const result = UserAgent.makeURI(value);
  if (!result) {
    throw new Error(`Not a URI: ${value}`);
  }
  return result;
}

/** The options which ask for it. */
function options({ fromUri, fromName, toUri, toName }: Wish): { from?: RequestParty; to?: RequestParty } {
  return { from: party(fromUri, fromName), to: party(toUri, toName) };
}

/** What is not given is there as undefined, which has to be as good as not there. */
function party(uriGiven: string | undefined, displayName: string | undefined): RequestParty | undefined {
  if (uriGiven === undefined && displayName === undefined) {
    return undefined;
  }
  return { uri: uriGiven === undefined ? undefined : uri(uriGiven), displayName };
}

const ALICE = '"Alice" <sip:alice@example.com>';
const ANONYMOUS = '"Anonymous" <sip:anonymous@anonymous.invalid>';

// `to` has the URI TARGET where the default is sent, which is not the same in all requests.
const cases: Array<{ name: string; wish: Wish; from: string; to: string }> = [
  { name: "nothing", wish: {}, from: ALICE, to: "<TARGET>" },
  {
    name: "URIs and names",
    wish: { fromUri: "sip:f@from.invalid", fromName: "From", toUri: "sip:t@to.invalid", toName: "To" },
    from: '"From" <sip:f@from.invalid>',
    to: '"To" <sip:t@to.invalid>'
  },
  {
    name: "only the URIs",
    wish: { fromUri: "sip:f@from.invalid", toUri: "sip:t@to.invalid" },
    from: '"Alice" <sip:f@from.invalid>',
    to: "<sip:t@to.invalid>"
  },
  {
    name: "only the names",
    wish: { fromName: "From", toName: "To" },
    from: '"From" <sip:alice@example.com>',
    to: '"To" <TARGET>'
  },
  { name: "empty names", wish: { fromName: "", toName: "" }, from: "<sip:alice@example.com>", to: "<TARGET>" },
  {
    name: "only what is in From",
    wish: { fromUri: "sip:f@from.invalid", fromName: "From" },
    from: '"From" <sip:f@from.invalid>',
    to: "<TARGET>"
  },
  {
    name: "only what is in To",
    wish: { toUri: "sip:t@to.invalid", toName: "To" },
    from: ALICE,
    to: '"To" <sip:t@to.invalid>'
  }
];

describe.each(cases)("From and To, the application gives $name", ({ wish, from, to }) => {
  const target = uri("sip:bob@example.com");
  let alice: UserFake;
  let peer: SwitchFake;

  /** Both headers of the request, without their tags. */
  function parties(request: string): { from: string; to: string } {
    const [f, t] = ["From", "To"].map((name) => header(request, name).replace(/;tag=[^;]+$/, ""));
    return { from: f, to: t };
  }

  function expected(uriByDefault: string, fromHeader = from): { from: string; to: string } {
    return { from: fromHeader, to: to.replace("TARGET", uriByDefault) };
  }

  beforeEach(async () => {
    alice = await makeUserFake("alice", "example.com", "Alice");
    peer = new SwitchFake(alice);
  });

  afterEach(() => alice.userAgent.stop());

  describe.each([
    { kind: "a call", anonymous: false },
    { kind: "an anonymous call", anonymous: true }
  ])("$kind", ({ anonymous }) => {
    const sentFrom = anonymous ? ANONYMOUS : from;

    it("INVITE, and the INVITE after a REFER", async () => {
      const inviter = new Inviter(alice.userAgent, target, { ...options(wish), anonymous });
      await inviter.invite();
      const invite = await peer.nextRequest("INVITE", 0);
      expect(invite).toMatch(/^INVITE sip:bob@example\.com SIP/);
      expect(parties(invite)).toStrictEqual(expected("sip:bob@example.com", sentFrom));

      // Without a delegate for it, the REFER is followed, with the options of the first call.
      peer.respond(invite, "200 OK", "SDP ANSWER", "peer");
      await expect.poll(() => inviter.state).toBe(SessionState.Established);
      const phoneTag = /;tag=(.+)$/.exec(header(invite, "From"))?.[1] ?? "";
      const call = { callId: header(invite, "Call-ID"), switchTag: "peer", phoneTag };
      peer.request(call, "REFER", { headers: ["Refer-To: <sip:carol@example.com>"] });
      const second = await peer.nextRequest("INVITE", 1);
      expect(second).toMatch(/^INVITE sip:carol@example\.com SIP/);
      expect(parties(second)).toStrictEqual(expected("sip:carol@example.com", sentFrom));
    });
  });

  it("MESSAGE", async () => {
    await new Messager(alice.userAgent, target, "text", "text/plain", options(wish)).message();
    expect(parties(await peer.nextRequest("MESSAGE", 0))).toStrictEqual(expected("sip:bob@example.com"));
  });

  it("REGISTER, also the one which unregisters", async () => {
    const registerer = new Registerer(alice.userAgent, options(wish));
    await registerer.register();
    const register = await peer.nextRequest("REGISTER", 0);
    peer.respond(register, "200 OK", "", "peer", [`Contact: ${header(register, "Contact")}`]);
    await registerer.unregister();
    const unregister = await peer.nextRequest("REGISTER", 1);
    peer.respond(unregister, "200 OK", "", "peer");
    for (const request of [register, unregister]) {
      expect(parties(request)).toStrictEqual(expected("sip:alice@example.com"));
    }
  });

  it("PUBLISH, also the one which unpublishes", async () => {
    const publisher = new Publisher(alice.userAgent, target, "presence", options(wish));
    await publisher.publish("content");
    const publish = await peer.nextRequest("PUBLISH", 0);
    peer.respond(publish, "200 OK", "", "peer", ["SIP-ETag: first", "Expires: 3600"]);
    await publisher.unpublish();
    const unpublish = await peer.nextRequest("PUBLISH", 1);
    peer.respond(unpublish, "200 OK", "", "peer", ["Expires: 0"]);
    for (const request of [publish, unpublish]) {
      expect(parties(request)).toStrictEqual(expected("sip:bob@example.com"));
    }
  });
});
