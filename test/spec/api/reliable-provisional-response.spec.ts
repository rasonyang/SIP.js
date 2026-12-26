import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Inviter, SessionState } from "../../../lib/index.js";
import { header, settle, SwitchFake } from "../../support/api/switch-fake.js";
import { makeUserFake, UserFake } from "../../support/user-fake.js";

/** Raw SIP messages to a whole user agent, see https://github.com/rasonyang/SIP.js/issues/35. */
describe("the RSeq of a reliable provisional response", () => {
  let phone: UserFake;
  let peer: SwitchFake;

  beforeEach(async () => {
    phone = await makeUserFake("bob", "example.com", "Bob");
    peer = new SwitchFake(phone);
  });

  afterEach(async () => {
    await phone.userAgent.stop();
  });

  describe("which the phone sends", () => {
    [
      { random: 0, first: 1 },
      { random: 1 - Number.EPSILON, first: 9999 }
    ].forEach(({ random, first }) => {
      it(`starts with ${first} when Math.random() returns ${random}, and goes up by one`, async () => {
        const sent = (): Array<string> => peer.received.map((message) => header(message, "RSeq")).filter(Boolean);
        phone.userAgent.delegate = {
          onInvite: (invitation): void => {
            invitation.progress().then(() => invitation.progress());
          }
        };
        vi.spyOn(Math, "random").mockReturnValue(random);
        const invite = peer.invite({ body: "SDP OFFER", headers: ["Require: 100rel"] });
        const call = await peer.ringing(invite);
        expect(sent()).toStrictEqual([`${first}`]);

        for (const rseq of [first, first + 1]) {
          peer.request(call, "PRACK", { headers: [`RAck: ${rseq} ${header(invite, "CSeq")}`] });
          await settle();
        }
        expect(sent()).toStrictEqual([`${first}`, `${first + 1}`]);
      });
    });
  });

  describe("which the phone receives", () => {
    let inviter: Inviter;
    let invite: string;

    beforeEach(async () => {
      inviter = new Inviter(phone.userAgent, phone.uri.clone());
      await inviter.invite();
      invite = await peer.nextRequest("INVITE", 0);
    });

    /** Sends a 183 for each RSeq, and returns the RAck of every PRACK of the phone. */
    async function acknowledged(...rseqs: Array<string>): Promise<Array<string>> {
      for (const rseq of rseqs) {
        peer.respond(invite, "183 Session Progress", "SDP ANSWER", "switch", ["Require: 100rel", `RSeq: ${rseq}`]);
        await settle();
      }
      return peer.requests("PRACK").map((prack) => header(prack, "RAck"));
    }

    // RFC 3262 wants at least 1, but SIP.js sends a 0 now and then up to version 0.22.0.
    ["0", "1", "9999"].forEach((first) => {
      const next = `${Number(first) + 1}`;

      it(`is acknowledged when it starts with ${first}, and the call is established`, async () => {
        const cseq = header(invite, "CSeq");
        expect(await acknowledged(first, next)).toStrictEqual([`${first} ${cseq}`, `${next} ${cseq}`]);
        peer.respond(invite, "200 OK", "SDP ANSWER", "switch");
        await peer.nextRequest("ACK", 0);
        expect(inviter.state).toBe(SessionState.Established);
      });

      it(`is acknowledged once when ${first} is sent again, and not when one after it is left out`, async () => {
        const cseq = header(invite, "CSeq");
        expect(await acknowledged(first, first, `${Number(first) + 2}`)).toStrictEqual([`${first} ${cseq}`]);
      });
    });

    it("is not acknowledged when it is not a number", async () => {
      expect(await acknowledged("none")).toStrictEqual([]);
    });
  });
});
