import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Invitation, Inviter, Session, SessionState, Web } from "../../../../lib/index.js";
import { body, header, settle, SwitchCall, SwitchFake } from "../../../support/api/switch-fake.js";
import { startPhone } from "../../../support/extensions/broadsoft/phone.js";
import { localIceOptions } from "../../../support/platform/web/fake-media.js";
import { UserFake } from "../../../support/user-fake.js";

/**
 * What the BroadSoft extension does, seen from the wire: a switch sends SIP messages as text to a phone, which is the
 * whole library with an application like the one in the README of the extension, and the messages the phone sends are
 * checked. Only the public API is used, so that these specs hold however the extension is built inside.
 *
 * The ones which need WebRTC, and so a browser. The others are in sip-messages.spec.ts.
 */
describe("BroadSoft SIP messages", () => {
  let phone: UserFake;
  let peer: SwitchFake;
  let sessions: Array<Session>;
  let events: Array<string>;
  let handled: Array<boolean>;
  let onNotify: (session: Session) => void;

  afterEach(async () => {
    await phone.userAgent.stop();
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
      ({ phone, peer, sessions, events, handled, onNotify } = await startPhone({
        sessionDescriptionHandlerFactory: Web.defaultSessionDescriptionHandlerFactory(() =>
          Promise.resolve(audioStream())
        ),
        sessionDescriptionHandlerFactoryOptions: localIceOptions
      }));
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
        expect(peer.statusCodes(hold)).toStrictEqual([200]);

        const talk = peer.notify(call, "talk");
        expect(await acceptReinvite(first + 1)).toBe("sendrecv -> sendrecv");
        expect(peer.statusCodes(talk)).toStrictEqual([200]);

        expect(events).toStrictEqual(["hold event: hold", "talk event: talk"]);
        expect(handled).toStrictEqual([true, true]);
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
        expect(peer.statusCodes(talk)).toStrictEqual([200]);

        const hold = peer.notify(call, "HOLD;id=1", { toTag: call.switchTag });
        expect(await acceptReinvite(first + 2)).toBe("sendonly -> recvonly");
        expect(peer.statusCodes(hold)).toStrictEqual([200]);
      });
    });

    it("sends no media during a hold, and sends again after a talk", async () => {
      const call = await answeredCall();
      const handler = sessions[0].sessionDescriptionHandler as Web.SessionDescriptionHandler;
      const sending = (): Array<boolean | undefined> =>
        (handler.peerConnection as RTCPeerConnection)
          .getSenders()
          .map((sender) => sender.getParameters().encodings[0].active);
      expect(sending()).toStrictEqual([true]);
      peer.notify(call, "hold");
      await acceptReinvite(0);
      expect(sending()).toStrictEqual([false]);
      peer.notify(call, "talk");
      await acceptReinvite(1);
      expect(sending()).toStrictEqual([true]);
    });

    it("sends no re-INVITE for a mute or an unknown body", async () => {
      const call = await answeredCall();
      const notifies = [
        peer.notify(call, "talk", { body: "mute" }),
        peer.notify(call, "talk", { body: "answer" }),
        peer.notify(call, "hold", { body: "talk" })
      ];
      await settle(200);
      expect(notifies.map((notify) => peer.statusCodes(notify))).toStrictEqual([[200], [200], [200]]);
      expect(events).toStrictEqual(["talk event: mute"]);
      expect(handled).toStrictEqual([true, false, false]);
      expect(peer.requests("INVITE")).toStrictEqual([]);
    });

    it("leaves another event to the application", async () => {
      const call = await answeredCall();
      const notify = peer.notify(call, "presence");
      await settle();
      expect(peer.statusCodes(notify)).toStrictEqual([200]);
      expect(events).toStrictEqual(["other event: presence"]);
      expect(handled).toStrictEqual([]);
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
      expect(refused.map((request) => peer.statusCodes(request))).toStrictEqual([[481], [481], [481], [481]]);
      expect(events).toStrictEqual([]);
    });

    it("refuses a talk with an unknown To tag when two calls have its Call-ID and From tag", async () => {
      const call = await answeredCall();
      const other = peer.invite({ callId: call.callId, fromTag: call.switchTag, body: await localSdp() });
      const second = await peer.ringing(other);
      await settle();
      expect(second.phoneTag).not.toBe(call.phoneTag);

      const talk = peer.notify(call, "talk", { toTag: call.switchTag });
      await settle();
      expect(peer.statusCodes(talk)).toStrictEqual([481]);
      expect(events).toStrictEqual([]);
    });
  });
});
