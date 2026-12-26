import { afterEach, beforeEach, describe, expect, it, vi, type Mocked } from "vitest";
/* eslint-disable @typescript-eslint/no-use-before-define */
import {
  Invitation,
  Inviter,
  Referral,
  RequestPendingError,
  Session,
  SessionDescriptionHandler,
  SessionInviteOptions,
  SessionState
} from "../../../lib/api/index.js";
import { URI } from "../../../lib/grammar/index.js";
import { IncomingResponse, OutgoingRequestDelegate, SignalingState } from "../../../lib/core/index.js";
import { EmitterSpy, makeEmitterSpy } from "../../support/emitter-spy.js";
import { connectUserFake, makeUserFake, UserFake } from "../../support/user-fake.js";
import { soon } from "../../support/core/utils.js";

const SIP_ACK = [expect.stringMatching(/^ACK/)];
const SIP_BYE = [expect.stringMatching(/^BYE/)];
const SIP_INVITE = [expect.stringMatching(/^INVITE/)];
const SIP_MESSAGE = [expect.stringMatching(/^MESSAGE/)];
const SIP_NOTIFY = [expect.stringMatching(/^NOTIFY/)];
const SIP_REFER = [expect.stringMatching(/^REFER/)];
const SIP_100 = [expect.stringMatching(/^SIP\/2.0 100/)];
const SIP_180 = [expect.stringMatching(/^SIP\/2.0 180/)];
const SIP_200 = [expect.stringMatching(/^SIP\/2.0 200/)];
const SIP_202 = [expect.stringMatching(/^SIP\/2.0 202/)];
const SIP_404 = [expect.stringMatching(/^SIP\/2.0 404/)];
const SIP_407 = [expect.stringMatching(/^SIP\/2.0 407/)];
const SIP_481 = [expect.stringMatching(/^SIP\/2.0 481/)];
const SIP_488 = [expect.stringMatching(/^SIP\/2.0 488/)];
const SIP_500 = [expect.stringMatching(/^SIP\/2.0 500/)];
const SIP_RETRY_AFTER = [expect.stringMatching(/Retry-After: /)];

//
// Simulatineous SIP Request Processing
//   The answers are scattered in the RFCS, but the following email reply
//   by Dale Worley does a very good job of pulling it all together...
//
// Q: Is it allowed to send an in-dialog request while a previous in-dialog
//    request (in same direction) has no final response?
//  Worley, Dale R (Dale) dworley at avaya.com
//  Tue Apr 10 12:19:03 EDT 2012
// --------
// > From: Iñaki Baz Castillo [ibc at aliax.net]
// >
// > Hi, what should do a UAS that receives an in-dialog request while it
// > has not yet replied a final response for a previous in-dialog
// > request?:
//
// ...
//
// https://lists.cs.columbia.edu/pipermail/sip-implementors/2012-April/028302.html
//
// TLDR;
// - A user agent should not send a request until the prior request is complete as
//   doing so will result in unexpected results as it becomes implementation dependent.
// - A user agent must treat received non-invite requests "atomically" and as such most
//   straight forward implementation is to serialize non-invite incoming requests.
// - One exception to that is the BYE request which should be sendable at any time and
//   handled upon receipt as it effects a state change per the state machine in RFC 5407.
// - Invite request handling needs to be aware that non-invite requests, including BYE,
//   may be occuring while an invite request is outstanding and guard accordingly.
// - Invite requests which arrive while an invite request is outstanding MUST be rejected.

/**
 * Session Integration Tests
 */

describe("API Session In-Dialog", () => {
  let alice: UserFake;
  let bob: UserFake;
  let target: URI;
  let inviter: Inviter;
  let inviterStateSpy: EmitterSpy<SessionState>;
  let invitation: Invitation;
  let invitationStateSpy: EmitterSpy<SessionState>;

  const inviterRequestDelegateMock = {
    onAccept: vi.fn(),
    onProgress: vi.fn(),
    onRedirect: vi.fn(),
    onReject: vi.fn(),
    onTrying: vi.fn()
  } as unknown as Mocked<Required<OutgoingRequestDelegate>>;

  function reinviteAccepted(withoutSdp: boolean): void {
    beforeEach(async () => {
      resetSpies();
      invitation.delegate = undefined;
      return inviter.invite({ withoutSdp }).then(() => alice.transport.waitSent()); // ACK
    });

    it("her ua should send INVITE, ACK", () => {
      const spy = alice.transportSendSpy;
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
      expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
    });

    it("her ua should receive 200", () => {
      const spy = alice.transportReceiveSpy;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]).toStrictEqual(SIP_200);
    });

    it("her signaling should be stable", () => {
      if (!inviter.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Stable);
    });

    it("his signaling should be stable", () => {
      if (!invitation.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Stable);
    });
  }

  function reinviteAcceptedAuthenticated(withoutSdp: boolean): void {
    beforeEach(async () => {
      resetSpies();
      invitation.delegate = undefined;
      {
        // Setup hacky thing to cause an auth rejection
        if (!invitation.dialog) {
          throw new Error("Session dialog undefined.");
        }
        const delegate = invitation.dialog.delegate; // save current dialog delegate
        invitation.dialog.delegate = {
          onInvite: (request): void => {
            if (!invitation.dialog) {
              throw new Error("Session dialog undefined.");
            }
            invitation.dialog.delegate = delegate; // restore dialog delegate
            // eslint-disable-next-line max-len
            const extraHeaders = [
              `Proxy-Authenticate: Digest realm="example.com", nonce="5cc8bf5800003e0181297d67d3a2e41aa964192a05e30fc4", qop="auth"`
            ];
            request.reject({ statusCode: 407, extraHeaders });
          }
        };
      }
      const session: Session = inviter;
      session.invite({ withoutSdp });
      await alice.transport.waitSent(); // ACK
      await bob.transport.waitReceived(); // INVITE
      await alice.transport.waitSent(); // ACK
    });

    it("her ua should send INVITE, ACK, INVITE, ACK", () => {
      const spy = alice.transportSendSpy;
      expect(spy).toHaveBeenCalledTimes(4);
      expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
      expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
      expect(spy.mock.calls[2]).toStrictEqual(SIP_INVITE);
      expect(spy.mock.calls[3]).toStrictEqual(SIP_ACK);
    });

    it("her ua should receive 407, 200", () => {
      const spy = alice.transportReceiveSpy;
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls[0]).toStrictEqual(SIP_407);
      expect(spy.mock.calls[1]).toStrictEqual(SIP_200);
    });

    it("her signaling should be stable", () => {
      if (!inviter.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Stable);
    });

    it("his signaling should be stable", () => {
      if (!invitation.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Stable);
    });
  }

  function reinviteAcceptedWithoutDescriptionFailure(withoutSdp: boolean): void {
    beforeEach(async () => {
      resetSpies();
      {
        // Setup hacky thing to cause undefined body returned once
        if (!invitation.sessionDescriptionHandler) {
          throw new Error("SDH undefined.");
        }
        const sdh = invitation.sessionDescriptionHandler as Mocked<SessionDescriptionHandler>;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (sdh as any).getDescriptionUndefinedBodyOnce = true;
      }
      const session: Session = inviter;
      return session.invite({ withoutSdp }).then(() => alice.transport.waitSent()); // ACK
    });

    if (withoutSdp) {
      it("her ua should send INVITE, ACK, BYE", () => {
        const spy = alice.transportSendSpy;
        expect(spy).toHaveBeenCalledTimes(3);
        expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
        expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
        expect(spy.mock.calls[2]).toStrictEqual(SIP_BYE);
      });

      it("her ua should receive 200, 200", () => {
        const spy = alice.transportReceiveSpy;
        expect(spy).toHaveBeenCalledTimes(2);
        expect(spy.mock.calls[0]).toStrictEqual(SIP_200);
        expect(spy.mock.calls[1]).toStrictEqual(SIP_200);
      });
    } else {
      it("her ua should send INVITE, ACK, BYE, 481", () => {
        const spy = alice.transportSendSpy;
        expect(spy).toHaveBeenCalledTimes(4);
        expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
        expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
        expect(spy.mock.calls[2]).toStrictEqual(SIP_BYE);
        expect(spy.mock.calls[3]).toStrictEqual(SIP_481);
      });

      it("her ua should receive 200, BYE, 481", () => {
        const spy = alice.transportReceiveSpy;
        expect(spy).toHaveBeenCalledTimes(3);
        expect(spy.mock.calls[0]).toStrictEqual(SIP_200);
        expect(spy.mock.calls[1]).toStrictEqual(SIP_BYE);
        expect(spy.mock.calls[2]).toStrictEqual(SIP_481);
      });
    }

    it("her signaling should be closed", () => {
      if (!inviter.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Closed);
    });

    it("his signaling should be closed", () => {
      if (!invitation.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Closed);
    });

    it("her session state should transition 'terminated'", () => {
      const spy = inviterStateSpy;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toStrictEqual(SessionState.Terminated);
    });

    it("his session state should transition 'terminated'", () => {
      const spy = invitationStateSpy;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toStrictEqual(SessionState.Terminated);
    });
  }

  function reinviteAcceptedOfferAnswerFailure(withoutSdp: boolean): void {
    beforeEach(async () => {
      resetSpies();
      invitation.delegate = undefined;
      const session: Session = inviter;
      return session
        .invite({ withoutSdp })
        .then(() => {
          const sessionDescriptionHandler = session.sessionDescriptionHandler;
          if (!sessionDescriptionHandler) {
            throw new Error("Session description handler undefined");
          }
          const sdh = sessionDescriptionHandler as Mocked<Required<SessionDescriptionHandler>>; // assumes a spy
          sdh.getDescription.mockImplementation(() => Promise.reject(new Error("Failed to get description.")));
          sdh.setDescription.mockImplementation(() => Promise.reject(new Error("Failed to set description.")));
        })
        .then(() => alice.transport.waitSent()); // ACK
    });

    if (withoutSdp) {
      it("her ua should send INVITE, ACK, BYE, 481", () => {
        const spy = alice.transportSendSpy;
        expect(spy).toHaveBeenCalledTimes(4);
        expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
        expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
        expect(spy.mock.calls[2]).toStrictEqual(SIP_BYE);
        expect(spy.mock.calls[3]).toStrictEqual(SIP_481);
      });

      it("her ua should receive 200, BYE, 481", () => {
        const spy = alice.transportReceiveSpy;
        expect(spy).toHaveBeenCalledTimes(3);
        expect(spy.mock.calls[0]).toStrictEqual(SIP_200);
        expect(spy.mock.calls[1]).toStrictEqual(SIP_BYE);
        expect(spy.mock.calls[2]).toStrictEqual(SIP_481);
      });
    } else {
      it("her ua should send INVITE, ACK, BYE", () => {
        const spy = alice.transportSendSpy;
        expect(spy).toHaveBeenCalledTimes(3);
        expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
        expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
        expect(spy.mock.calls[2]).toStrictEqual(SIP_BYE);
      });

      it("her ua should receive 200, 200", () => {
        const spy = alice.transportReceiveSpy;
        expect(spy).toHaveBeenCalledTimes(2);
        expect(spy.mock.calls[0]).toStrictEqual(SIP_200);
        expect(spy.mock.calls[1]).toStrictEqual(SIP_200);
      });
    }

    it("her signaling should be closed", () => {
      if (!inviter.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Closed);
    });

    it("his signaling should be closed", () => {
      if (!invitation.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Closed);
    });

    it("her session state should transition 'terminated'", () => {
      const spy = inviterStateSpy;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toStrictEqual(SessionState.Terminated);
    });

    it("his session state should transition 'terminated'", () => {
      const spy = invitationStateSpy;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toStrictEqual(SessionState.Terminated);
    });
  }

  function reinviteInProgress(withoutSdp: boolean): void {
    beforeEach(async () => {
      resetSpies();
      invitation.delegate = {
        onInvite: (): void => {
          return;
        } // ignore invite
      };
      // Hold his description back, so that the request stays in progress
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (invitation.sessionDescriptionHandler as any).getDescriptionHoldOnce = true;
      const received = bob.transport.waitReceived(); // INVITE
      await inviter.invite({ withoutSdp });
      await received;
    });

    it("her ua should send INVITE", () => {
      const spy = alice.transportSendSpy;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
    });

    it("her ua should reject an additional INVITE", () => {
      inviter.invite({ withoutSdp }).catch((error: Error) => {
        expect(error).toStrictEqual(expect.any(RequestPendingError));
      });
    });

    if (withoutSdp) {
      it("her signaling should be stable", () => {
        if (!inviter.dialog) {
          expect.fail("Session dialog undefined");
        }
        expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Stable);
      });

      it("his signaling should be stable", () => {
        if (!invitation.dialog) {
          expect.fail("Session dialog undefined");
        }
        expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Stable);
      });
    } else {
      it("her signaling should be have local offer", () => {
        if (!inviter.dialog) {
          expect.fail("Session dialog undefined");
        }
        expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.HaveLocalOffer);
      });

      it("his signaling should be has remote offer", () => {
        if (!invitation.dialog) {
          expect.fail("Session dialog undefined");
        }
        expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.HaveRemoteOffer);
      });
    }
  }

  function reinviteRejected(withoutSdp: boolean): void {
    beforeEach(async () => {
      resetSpies();
      {
        // Setup hacky thing to cause a rejection once
        if (!invitation.sessionDescriptionHandler) {
          throw new Error("SDH undefined.");
        }
        const sdh = invitation.sessionDescriptionHandler as Mocked<SessionDescriptionHandler>;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (sdh as any).getDescriptionRejectOnce = true;
      }
      const session: Session = inviter;
      return session.invite({ withoutSdp }).then(() => alice.transport.waitSent()); // ACK
    });

    it("her ua should send INVITE, ACK", () => {
      const spy = alice.transportSendSpy;
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
      expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
    });

    it("her ua should receive 488", () => {
      const spy = alice.transportReceiveSpy;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]).toStrictEqual(SIP_488);
    });

    it("her signaling should be stable", () => {
      if (!inviter.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Stable);
    });

    it("his signaling should be stable", () => {
      if (!invitation.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Stable);
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  function reinviteRejectedRollbackFailure(withoutSdp: boolean): void {
    beforeEach(async () => {
      resetSpies();
      {
        // Setup hacky thing to cause a rejection once
        if (!invitation.sessionDescriptionHandler) {
          throw new Error("SDH undefined.");
        }
        const sdh = invitation.sessionDescriptionHandler as Mocked<SessionDescriptionHandler>;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (sdh as any).getDescriptionRejectOnce = true;
      }
      const session: Session = inviter;
      return session
        .invite({ withoutSdp: false }) // Note that rollback on reject this only happens INVITE with SDP
        .then(() => {
          const sessionDescriptionHandler = session.sessionDescriptionHandler;
          if (!sessionDescriptionHandler) {
            throw new Error("Session description handler undefined");
          }
          const sdh = sessionDescriptionHandler as Mocked<Required<SessionDescriptionHandler>>; // assumes a spy
          sdh.rollbackDescription.mockImplementation(() =>
            Promise.reject(new Error("Failed to rollback description."))
          );
        })
        .then(() => alice.transport.waitSent()) // ACK
        .then(() => {
          bob.transportSendSpy.mockReturnValue(Promise.resolve()); // drop messages, which is the 200 to the BYE
        });
    });

    afterEach(() => {
      bob.transportSendSpy.mockReset(); // calls the original again
    });

    it("her ua should send INVITE, ACK, BYE", () => {
      const spy = alice.transportSendSpy;
      expect(spy).toHaveBeenCalledTimes(3);
      expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
      expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
      expect(spy.mock.calls[2]).toStrictEqual(SIP_BYE);
    });

    it("her ua should receive 488", () => {
      const spy = alice.transportReceiveSpy;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]).toStrictEqual(SIP_488);
    });

    it("her signaling should be closed", () => {
      if (!inviter.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Closed);
    });

    it("his signaling should be closed", () => {
      if (!invitation.dialog) {
        expect.fail("Session dialog undefined");
      }
      expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Closed);
    });

    it("her session state should transition 'terminated'", () => {
      const spy = inviterStateSpy;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toStrictEqual(SessionState.Terminated);
    });

    it("his session state should transition 'terminated'", () => {
      const spy = invitationStateSpy;
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toStrictEqual(SessionState.Terminated);
    });
  }

  function reinviteSuite(withoutSdp: boolean): void {
    describe("Alice invite() accepted", () => {
      reinviteAccepted(withoutSdp);

      describe("Alice invite() accepted", () => {
        reinviteAccepted(withoutSdp);
      });
    });

    describe("Alice invite() accepted authenticated", () => {
      reinviteAcceptedAuthenticated(withoutSdp);
    });

    describe("Alice invite() accepted without description failure", () => {
      reinviteAcceptedWithoutDescriptionFailure(withoutSdp);
    });

    describe("Alice invite() accepted offer/answer failure", () => {
      reinviteAcceptedOfferAnswerFailure(withoutSdp);
    });

    describe("Alice invite() rejected", () => {
      reinviteRejected(withoutSdp);

      describe("Alice invite() accepted", () => {
        reinviteAccepted(withoutSdp);
      });
    });

    describe("Alice invite() rejected rollback failure", () => {
      reinviteRejectedRollbackFailure(withoutSdp);
    });

    describe("Alice invite() request in progress", () => {
      reinviteInProgress(withoutSdp);
    });
  }

  function resetSpies(): void {
    alice.transportReceiveSpy.mockClear();
    alice.transportSendSpy.mockClear();
    bob.transportReceiveSpy.mockClear();
    bob.transportSendSpy.mockClear();
    inviterStateSpy.mockClear();
    if (invitationStateSpy) {
      invitationStateSpy.mockClear();
    }
    inviterRequestDelegateMock.onAccept.mockClear();
    inviterRequestDelegateMock.onProgress.mockClear();
    inviterRequestDelegateMock.onRedirect.mockClear();
    inviterRequestDelegateMock.onReject.mockClear();
    inviterRequestDelegateMock.onTrying.mockClear();
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    alice = await makeUserFake("alice", "example.com", "Alice");
    bob = await makeUserFake("bob", "example.com", "Bob");
    connectUserFake(alice, bob);
  });

  afterEach(async () => {
    return alice.userAgent
      .stop()
      .then(() => expect(alice.isShutdown()).toBe(true))
      .then(() => bob.userAgent.stop())
      .then(() => expect(bob.isShutdown()).toBe(true))
      .then(() => vi.useRealTimers());
  });

  describe("In Dialog...", () => {
    beforeEach(async () => {
      target = bob.uri;
      bob.userAgent.delegate = {
        onInvite: (session): void => {
          invitation = session;
          invitationStateSpy = makeEmitterSpy(invitation.stateChange, bob.userAgent.getLogger("Bob"));
        }
      };
      inviter = new Inviter(alice.userAgent, target);
      inviterStateSpy = makeEmitterSpy(inviter.stateChange, alice.userAgent.getLogger("Alice"));
      await soon();
    });

    describe("Alice invite() without sdp", () => {
      beforeEach(async () => {
        inviter.invite({ withoutSdp: true });
        await bob.transport.waitSent();
      });

      describe("Bob accept() ACK dropped", () => {
        beforeEach(async () => {
          resetSpies();
          bob.transport.receiveDropOnce(); // ACK
          invitation.accept();
          await alice.transport.waitSent(); // ACK
        });

        it("her session state should be `established`", () => {
          expect(inviter.state).toBe(SessionState.Established);
        });

        it("his session state should be `established`", () => {
          expect(invitation.state).toBe(SessionState.Established);
        });

        describe("Re-INVITE race", () => {
          beforeEach(async () => {
            resetSpies();
            invitation.delegate = undefined;
            inviter.invite();
            await bob.transport.waitSent(); // 500
          });

          it("her ua should send INVITE, ACK", () => {
            const spy = alice.transportSendSpy;
            expect(spy).toHaveBeenCalledTimes(2);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
          });

          it("her ua should receive 500 with Retry-After", () => {
            const spy = alice.transportReceiveSpy;
            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_500);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_RETRY_AFTER);
          });

          it("her signaling should be stable", () => {
            if (!inviter.dialog) {
              expect.fail("Session dialog undefined");
            }
            expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Stable);
          });

          it("his signaling should be have-local-offer", () => {
            if (!invitation.dialog) {
              expect.fail("Session dialog undefined");
            }
            expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.HaveLocalOffer);
          });

          it("her session state should be `established`", () => {
            expect(inviter.state).toBe(SessionState.Established);
          });

          it("his session state should be `established`", () => {
            expect(invitation.state).toBe(SessionState.Established);
          });
        });
      });

      describe("Bob accept() ACK processing", () => {
        beforeEach(async () => {
          resetSpies();
          invitation.accept();
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (invitation.sessionDescriptionHandler as any).setDescriptionWaitOnce = true;
          await alice.transport.waitSent(); // ACK
        });

        it("her session state should be `established`", () => {
          expect(inviter.state).toBe(SessionState.Established);
        });

        it("his session state should be `established`", () => {
          expect(invitation.state).toBe(SessionState.Established);
        });

        describe("Re-INVITE race", () => {
          beforeEach(async () => {
            resetSpies();
            invitation.delegate = undefined;
            inviter.invite();
            await bob.transport.waitSent();
            await soon(1);
          });

          it("her ua should send INVITE, ACK", () => {
            const spy = alice.transportSendSpy;
            expect(spy).toHaveBeenCalledTimes(2);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
          });

          it("her ua should receive 500 with Retry-After", () => {
            const spy = alice.transportReceiveSpy;
            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_500);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_RETRY_AFTER);
          });

          it("her signaling should be stable", () => {
            if (!inviter.dialog) {
              expect.fail("Session dialog undefined");
            }
            expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Stable);
          });

          it("his signaling should be stable", () => {
            if (!invitation.dialog) {
              expect.fail("Session dialog undefined");
            }
            expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Stable);
          });

          it("her session state should be `established`", () => {
            expect(inviter.state).toBe(SessionState.Established);
          });

          it("his session state should be `established`", () => {
            expect(invitation.state).toBe(SessionState.Established);
          });
        });
      });
    });

    describe("Alice invite() with sdp", () => {
      beforeEach(async () => {
        return inviter.invite().then(() => bob.transport.waitSent());
      });

      describe("Bob accept() ACK dropped", () => {
        beforeEach(async () => {
          resetSpies();
          bob.transport.receiveDropOnce(); // ACK
          invitation.accept();
          await alice.transport.waitSent(); // ACK
        });

        it("her session state should be `established`", () => {
          expect(inviter.state).toBe(SessionState.Established);
        });

        it("his session state should be `established`", () => {
          expect(invitation.state).toBe(SessionState.Established);
        });

        describe("Re-INVITE race", () => {
          beforeEach(async () => {
            resetSpies();
            invitation.delegate = undefined;
            inviter.invite();
            await bob.transport.waitSent();
            await alice.transport.waitSent();
          });

          it("her ua should send INVITE, ACK", () => {
            const spy = alice.transportSendSpy;
            expect(spy).toHaveBeenCalledTimes(2);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
          });

          it("her ua should receive 200", () => {
            const spy = alice.transportReceiveSpy;
            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_200);
          });

          it("her signaling should be stable", () => {
            if (!inviter.dialog) {
              expect.fail("Session dialog undefined");
            }
            expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Stable);
          });

          it("his signaling should be stable", () => {
            if (!invitation.dialog) {
              expect.fail("Session dialog undefined");
            }
            expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Stable);
          });

          it("her session state should be `established`", () => {
            expect(inviter.state).toBe(SessionState.Established);
          });

          it("his session state should be `established`", () => {
            expect(invitation.state).toBe(SessionState.Established);
          });
        });
      });

      describe("Bob accept()", () => {
        beforeEach(async () => {
          resetSpies();
          return invitation.accept().then(() => alice.transport.waitSent()); // ACK
        });

        it("her session state should be `established`", () => {
          expect(inviter.state).toBe(SessionState.Established);
        });

        it("his session state should be `established`", () => {
          expect(invitation.state).toBe(SessionState.Established);
        });

        describe("Re-INVITE with SDP...", () => {
          reinviteSuite(false);
        });

        describe("Re-INVITE without SDP...", () => {
          reinviteSuite(true);
        });

        describe("Re-INVITE with SDP failure...", () => {
          describe("Alice invite() failure", () => {
            beforeEach(async () => {
              resetSpies();
              const session: Session = inviter;
              const sessionDescriptionHandler = session.sessionDescriptionHandler;
              if (!sessionDescriptionHandler) {
                throw new Error("Session description handler undefined");
              }
              const sdh = sessionDescriptionHandler as Mocked<Required<SessionDescriptionHandler>>;
              sdh.getDescription.mockImplementation(() => Promise.reject(new Error("Failed to get description.")));
              return session.invite().catch(() => {
                return;
              });
            });

            it("her ua should send nothing", () => {
              const spy = alice.transportSendSpy;
              expect(spy).toHaveBeenCalledTimes(0);
            });

            it("her signaling should be stable", () => {
              if (!inviter.dialog) {
                expect.fail("Session dialog undefined");
              }
              expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Stable);
            });

            it("his signaling should be stable", () => {
              if (!invitation.dialog) {
                expect.fail("Session dialog undefined");
              }
              expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Stable);
            });
          });
        });

        describe("Re-INVITE refused or not sent leaves the session as it was...", () => {
          const modifier = (description: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> =>
            Promise.resolve(description);
          const before = {
            sessionDescriptionHandlerModifiers: [modifier],
            sessionDescriptionHandlerOptions: { constraints: { audio: true } }
          };
          const change = {
            sessionDescriptionHandlerModifiers: [],
            sessionDescriptionHandlerOptions: { constraints: {} }
          };
          let session: Session;
          let herSdh: Mocked<Required<SessionDescriptionHandler>>;
          let hisSdh: Mocked<Required<SessionDescriptionHandler>>;

          function reinvite(from: Session, options: SessionInviteOptions = {}): Promise<string> {
            return new Promise((resolve) => {
              const requestDelegate = {
                onAccept: (): void => resolve("accepted"),
                onReject: (response: IncomingResponse): void => resolve(`refused ${response.message.statusCode}`)
              };
              from.invite({ ...options, requestDelegate }).catch((error: Error) => resolve(error.message));
            });
          }

          async function microtasks(): Promise<void> {
            for (let i = 0; i < 50; i++) {
              await Promise.resolve();
            }
          }

          function refuseOnce(): void {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (hisSdh as any).getDescriptionRejectOnce = true;
          }

          function expectUnchanged(): void {
            expect(session.sessionDescriptionHandlerModifiersReInvite).toStrictEqual([modifier]);
            expect(session.sessionDescriptionHandlerOptionsReInvite).toStrictEqual({ constraints: { audio: true } });
            expect(session.state).toBe(SessionState.Established);
          }

          beforeEach(async () => {
            session = inviter;
            herSdh = inviter.sessionDescriptionHandler as Mocked<Required<SessionDescriptionHandler>>;
            hisSdh = invitation.sessionDescriptionHandler as Mocked<Required<SessionDescriptionHandler>>;
            expect(await reinvite(session, before)).toBe("accepted");
            herSdh.rollbackDescription.mockClear();
          });

          for (const withoutSdp of [false, true]) {
            describe(withoutSdp ? "without SDP" : "with SDP", () => {
              it("refused, and the next one may be sent from inside onReject", async () => {
                refuseOnce();
                const next = await new Promise<string>((resolve) => {
                  const onReject = (): void => {
                    expectUnchanged();
                    expect(herSdh.rollbackDescription).toHaveBeenCalledTimes(withoutSdp ? 0 : 1);
                    resolve(reinvite(session, { withoutSdp }));
                  };
                  session.invite({ ...change, withoutSdp, requestDelegate: { onReject } });
                });
                expect(next).toBe("accepted");
              });

              it("timed out", async () => {
                bob.transport.receiveDropOnce();
                const outcome = reinvite(session, { ...change, withoutSdp });
                await bob.transport.waitReceived();
                vi.advanceTimersByTime(32000);
                expect(await outcome).toBe("refused 408");
                expectUnchanged();
                expect(await reinvite(session, { withoutSdp })).toBe("accepted");
              });

              it("not sent as the ACK of the peer is outstanding", async () => {
                alice.transportSendSpy.mockImplementation(() => Promise.resolve()); // the 200 never arrives
                invitation.invite();
                await alice.transport.waitReceived();
                await microtasks();
                expect(alice.transportSendSpy.mock.lastCall).toStrictEqual(SIP_200);
                expect(await reinvite(session, { ...change, withoutSdp })).toBe(
                  "There is an ongoing re-INVITE server transaction."
                );
                expectUnchanged();
                expect(herSdh.rollbackDescription).toHaveBeenCalledTimes(withoutSdp ? 0 : 1);
                alice.transportSendSpy.mockReset(); // calls the original again
              });
            });
          }

          it("no offer, so nothing of its own to roll back", async () => {
            herSdh.getDescription.mockReturnValue(Promise.reject(new Error("No offer.")));
            expect(await reinvite(session, change)).toBe("No offer.");
            expectUnchanged();
            expect(herSdh.rollbackDescription).not.toHaveBeenCalled();
          });

          it("refused, with a session description handler which has no rollback", async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (herSdh as any).rollbackDescription = undefined;
            refuseOnce();
            expect(await reinvite(session, change)).toBe("refused 488");
            expectUnchanged();
          });

          it("refused, and a re-INVITE of the peer waits for the rollback", async () => {
            let rolledBack = (): void => expect.fail("No rollback.");
            herSdh.rollbackDescription.mockReturnValue(new Promise<void>((resolve) => (rolledBack = resolve)));
            refuseOnce();
            const outcome = reinvite(session, change);
            await alice.transport.waitReceived(); // 488
            herSdh.setDescription.mockClear();
            herSdh.setDescription.mockReturnValue(Promise.resolve());
            herSdh.getDescription.mockReturnValue(
              Promise.resolve({ contentType: "application/sdp", body: "SDP ANSWER" })
            );
            const outcomeOfPeer = reinvite(invitation);
            await alice.transport.waitReceived(); // INVITE
            await microtasks();
            expect(herSdh.setDescription).not.toHaveBeenCalled();
            rolledBack();
            expect(await outcome).toBe("refused 488");
            expect(await outcomeOfPeer).toBe("accepted");
            expect(herSdh.setDescription.mock.lastCall?.[2]).toStrictEqual([modifier]);
          });

          for (const isAnswered of [true, false]) {
            it(`not sent as the peer got ahead, whose offer is ${isAnswered ? "" : "not "}answered`, async () => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (herSdh as any).getDescriptionHoldOnce = true;
              const outcome = reinvite(session, change);
              let answer = (): void => expect.fail("Not asked for an answer.");
              herSdh.setDescription.mockReturnValue(Promise.resolve());
              herSdh.getDescription.mockReturnValue(
                new Promise((resolve, reject) => {
                  answer = (): void =>
                    isAnswered
                      ? resolve({ contentType: "application/sdp", body: "SDP ANSWER" })
                      : reject(new Error("No answer."));
                })
              );
              const outcomeOfPeer = reinvite(invitation);
              await alice.transport.waitReceived(); // INVITE
              await microtasks();
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (herSdh as any).getDescriptionRelease();
              expect(await outcome).toBe("There is an ongoing re-INVITE server transaction.");
              expectUnchanged();
              await expect(session.invite()).rejects.toThrow(RequestPendingError);
              expect(herSdh.rollbackDescription).not.toHaveBeenCalled(); // it would roll back the offer of the peer
              answer();
              expect(await outcomeOfPeer).toBe(isAnswered ? "accepted" : "refused 488");
              expect(herSdh.rollbackDescription).toHaveBeenCalledTimes(isAnswered ? 0 : 1);
              expectUnchanged();
            });
          }

          it("a refused re-INVITE of the peer leaves her offer alone which is about to be sent", async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (herSdh as any).getDescriptionHoldOnce = true;
            const outcome = reinvite(session, change);
            expect(await reinvite(invitation)).toBe("refused 488");
            expect(herSdh.rollbackDescription).not.toHaveBeenCalled();
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (herSdh as any).getDescriptionRelease();
            expect(await outcome).toBe("accepted");
            expect(session.state).toBe(SessionState.Established);
          });
        });

        describe("Re-INVITE with SDP send BYE race...", () => {
          describe("Alice invite(), bye()", () => {
            beforeEach(async () => {
              resetSpies();
              invitation.delegate = undefined;
              return inviter
                .invite()
                .then(() => inviter.bye())
                .then(() => alice.transport.waitSent());
            });

            it("her ua should send INVITE, ACK, BYE", () => {
              const spy = alice.transportSendSpy;
              expect(spy).toHaveBeenCalledTimes(3);
              expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
              expect(spy.mock.calls[1]).toStrictEqual(SIP_BYE);
              expect(spy.mock.calls[2]).toStrictEqual(SIP_ACK);
            });

            it("her ua should receive 200, 200", () => {
              const spy = alice.transportReceiveSpy;
              expect(spy).toHaveBeenCalledTimes(2);
              expect(spy.mock.calls[0]).toStrictEqual(SIP_200);
              expect(spy.mock.calls[1]).toStrictEqual(SIP_200);
            });

            it("her signaling should be closed", () => {
              if (!inviter.dialog) {
                expect.fail("Session dialog undefined");
              }
              expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Closed);
            });

            it("his signaling should be closed", () => {
              if (!invitation.dialog) {
                expect.fail("Session dialog undefined");
              }
              expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Closed);
            });
          });
        });

        describe("Re-INVITE without SDP send BYE race...", () => {
          describe("Alice invite(), bye()", () => {
            beforeEach(async () => {
              resetSpies();
              invitation.delegate = undefined;
              return inviter
                .invite({ withoutSdp: true })
                .then(() => inviter.bye())
                .then(() => alice.transport.waitSent());
            });

            it("her ua should send INVITE, ACK, BYE", () => {
              const spy = alice.transportSendSpy;
              expect(spy).toHaveBeenCalledTimes(3);
              expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
              expect(spy.mock.calls[1]).toStrictEqual(SIP_BYE);
              expect(spy.mock.calls[2]).toStrictEqual(SIP_ACK);
            });

            it("her ua should receive 200, 200", () => {
              const spy = alice.transportReceiveSpy;
              expect(spy).toHaveBeenCalledTimes(2);
              expect(spy.mock.calls[0]).toStrictEqual(SIP_200);
              expect(spy.mock.calls[1]).toStrictEqual(SIP_200);
            });

            it("her signaling should be closed", () => {
              if (!inviter.dialog) {
                expect.fail("Session dialog undefined");
              }
              expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Closed);
            });

            it("his signaling should be closed", () => {
              if (!invitation.dialog) {
                expect.fail("Session dialog undefined");
              }
              expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Closed);
            });
          });
        });

        describe("Re-INVITE with SDP receive BYE race...", () => {
          describe("Alice invite(), Bob bye()", () => {
            beforeEach(async () => {
              resetSpies();
              invitation.delegate = undefined;
              return inviter
                .invite()
                .then(() => invitation.bye())
                .then(() => alice.transport.waitSent());
            });

            it("her ua should send INVITE, 200, ACK", () => {
              const spy = alice.transportSendSpy;
              expect(spy).toHaveBeenCalledTimes(3);
              expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
              expect(spy.mock.calls[1]).toStrictEqual(SIP_200);
              expect(spy.mock.calls[2]).toStrictEqual(SIP_ACK);
            });

            it("her ua should receive BYE, 488", () => {
              const spy = alice.transportReceiveSpy;
              expect(spy).toHaveBeenCalledTimes(2);
              expect(spy.mock.calls[0]).toStrictEqual(SIP_BYE);
              expect(spy.mock.calls[1]).toStrictEqual(SIP_488);
            });

            it("her signaling should be closed", () => {
              if (!inviter.dialog) {
                expect.fail("Session dialog undefined");
              }
              expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Closed);
            });

            it("his signaling should be closed", () => {
              if (!invitation.dialog) {
                expect.fail("Session dialog undefined");
              }
              expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Closed);
            });
          });
        });

        describe("Re-INVITE without SDP receive BYE race...", () => {
          describe("Alice invite(), Bob bye()", () => {
            beforeEach(async () => {
              resetSpies();
              invitation.delegate = undefined;
              return inviter
                .invite({ withoutSdp: true })
                .then(() => bob.transport.waitSent())
                .then(() => invitation.bye())
                .then(() => alice.transport.waitSent());
            });

            it("her ua should send INVITE, 200, ACK", () => {
              const spy = alice.transportSendSpy;
              expect(spy).toHaveBeenCalledTimes(3);
              expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
              expect(spy.mock.calls[1]).toStrictEqual(SIP_200);
              expect(spy.mock.calls[2]).toStrictEqual(SIP_ACK);
            });

            it("her ua should receive 200, BYE", () => {
              const spy = alice.transportReceiveSpy;
              expect(spy).toHaveBeenCalledTimes(2);
              expect(spy.mock.calls[0]).toStrictEqual(SIP_200);
              expect(spy.mock.calls[1]).toStrictEqual(SIP_BYE);
            });

            it("her signaling should be closed", () => {
              if (!inviter.dialog) {
                expect.fail("Session dialog undefined");
              }
              expect(inviter.dialog.signalingState).toStrictEqual(SignalingState.Closed);
            });

            it("his signaling should be closed", () => {
              if (!invitation.dialog) {
                expect.fail("Session dialog undefined");
              }
              expect(invitation.dialog.signalingState).toStrictEqual(SignalingState.Closed);
            });
          });
        });

        describe("REFER Alice with default handler", () => {
          beforeEach(async () => {
            resetSpies();
            inviter.delegate = undefined;
            const referTo = new URI("sip", "carol", "example.com");
            return invitation
              .refer(referTo)
              .then(() => alice.transport.waitSent()) // 202
              .then(() => alice.transport.waitSent()) // INVITE
              .then(() => bob.transport.waitSent()); // 200
          });

          it("her ua should send 202, INVITE, ACK, NOTIFY", () => {
            const spy = alice.transportSendSpy;
            expect(spy).toHaveBeenCalledTimes(4);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_202);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_INVITE);
            expect(spy.mock.calls[2]).toStrictEqual(SIP_ACK);
            expect(spy.mock.calls[3]).toStrictEqual(SIP_NOTIFY);
          });

          it("her ua should receive REFER, 404, 200", () => {
            const spy = alice.transportReceiveSpy;
            expect(spy).toHaveBeenCalledTimes(3);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_REFER);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_404); // fake transport wired to Bob (not Carol, and thus the 404)
            expect(spy.mock.calls[2]).toStrictEqual(SIP_200); // response to the NOTIFY
          });

          it("her session state should be `established`", () => {
            expect(inviter.state).toBe(SessionState.Established);
          });

          it("his session state should be `established`", () => {
            expect(invitation.state).toBe(SessionState.Established);
          });
        });

        describe("REFER Alice with delegated handler", () => {
          beforeEach(async () => {
            resetSpies();
            inviter.delegate = {
              onRefer(referral: Referral): void {
                referral.accept().then(() => {
                  const refereeInviter = referral.makeInviter();
                  refereeInviter.invite();
                });
              }
            };
            const referTo = new URI("sip", "carol", "example.com");
            return invitation
              .refer(referTo)
              .then(() => alice.transport.waitSent()) // 202
              .then(() => alice.transport.waitSent()) // INVITE
              .then(() => bob.transport.waitSent()); // 200
          });

          it("her ua should send 202, INVITE, ACK, NOTIFY", () => {
            const spy = alice.transportSendSpy;
            expect(spy).toHaveBeenCalledTimes(4);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_202);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_INVITE);
            expect(spy.mock.calls[2]).toStrictEqual(SIP_ACK);
            expect(spy.mock.calls[3]).toStrictEqual(SIP_NOTIFY);
          });

          it("her ua should receive REFER, 404, 200", () => {
            const spy = alice.transportReceiveSpy;
            expect(spy).toHaveBeenCalledTimes(3);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_REFER);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_404); // fake transport wired to Bob (not Carol, and thus the 404)
            expect(spy.mock.calls[2]).toStrictEqual(SIP_200); // response to the NOTIFY
          });

          it("her session state should be `established`", () => {
            expect(inviter.state).toBe(SessionState.Established);
          });

          it("his session state should be `established`", () => {
            expect(invitation.state).toBe(SessionState.Established);
          });
        });

        describe("REFER Bob with default handler", () => {
          beforeEach(async () => {
            resetSpies();
            invitation.delegate = undefined;
            const referTo = new URI("sip", "carol", "example.com");
            return inviter
              .refer(referTo)
              .then(() => bob.transport.waitSent()) // 202
              .then(() => bob.transport.waitSent()) // INVITE
              .then(() => alice.transport.waitSent()); // 200
          });

          it("his ua should send 202, INVITE, ACK, NOTIFY", () => {
            const spy = bob.transportSendSpy;
            expect(spy).toHaveBeenCalledTimes(4);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_202);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_INVITE);
            expect(spy.mock.calls[2]).toStrictEqual(SIP_ACK);
            expect(spy.mock.calls[3]).toStrictEqual(SIP_NOTIFY);
          });

          it("his ua should receive REFER, 404, 200", () => {
            const spy = bob.transportReceiveSpy;
            expect(spy).toHaveBeenCalledTimes(3);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_REFER);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_404); // fake transport wired to Bob (not Carol, and thus the 404)
            expect(spy.mock.calls[2]).toStrictEqual(SIP_200); // response to the NOTIFY
          });

          it("her session state should be `established`", () => {
            expect(inviter.state).toBe(SessionState.Established);
          });

          it("his session state should be `established`", () => {
            expect(invitation.state).toBe(SessionState.Established);
          });
        });

        describe("REFER Bob with delegated handler", () => {
          beforeEach(async () => {
            resetSpies();
            invitation.delegate = {
              onRefer(referral: Referral): void {
                referral.accept().then(() => {
                  const refereeInviter = referral.makeInviter();
                  refereeInviter.invite();
                });
              }
            };
            const referTo = new URI("sip", "carol", "example.com");
            return inviter
              .refer(referTo)
              .then(() => bob.transport.waitSent()) // 202
              .then(() => bob.transport.waitSent()) // INVITE
              .then(() => alice.transport.waitSent()); // 200
          });

          it("his ua should send 202, INVITE, ACK, NOTIFY", () => {
            const spy = bob.transportSendSpy;
            expect(spy).toHaveBeenCalledTimes(4);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_202);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_INVITE);
            expect(spy.mock.calls[2]).toStrictEqual(SIP_ACK);
            expect(spy.mock.calls[3]).toStrictEqual(SIP_NOTIFY);
          });

          it("his ua should receive REFER, 404, 200", () => {
            const spy = bob.transportReceiveSpy;
            expect(spy).toHaveBeenCalledTimes(3);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_REFER);
            expect(spy.mock.calls[1]).toStrictEqual(SIP_404); // fake transport wired to Bob (not Carol, and thus the 404)
            expect(spy.mock.calls[2]).toStrictEqual(SIP_200); // response to the NOTIFY
          });

          it("her session state should be `established`", () => {
            expect(inviter.state).toBe(SessionState.Established);
          });

          it("his session state should be `established`", () => {
            expect(invitation.state).toBe(SessionState.Established);
          });
        });

        describe("MESSAGE with default handler", () => {
          beforeEach(async () => {
            resetSpies();
            inviter.delegate = undefined;
            invitation.delegate = undefined;
            inviter.message();
            await alice.transport.waitSent(); // MESSAGE
          });

          it("her ua should send MESSAGE", () => {
            const spy = alice.transportSendSpy;
            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_MESSAGE);
          });

          it("her ua should receive 200", () => {
            const spy = alice.transportReceiveSpy;
            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_200); // response to the MESSAGE
          });

          it("her session state should be `established`", () => {
            expect(inviter.state).toBe(SessionState.Established);
          });

          it("his session state should be `established`", () => {
            expect(invitation.state).toBe(SessionState.Established);
          });
        });

        describe("MESSAGE with delegated handler", () => {
          beforeEach(async () => {
            resetSpies();
            inviter.delegate = undefined;
            invitation.delegate = {
              onMessage: (request): Promise<void> => request.accept()
            };
            inviter.message();
            await alice.transport.waitSent(); // MESSAGE
          });

          it("her ua should send MESSAGE", () => {
            const spy = alice.transportSendSpy;
            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_MESSAGE);
          });

          it("her ua should receive 200", () => {
            const spy = alice.transportReceiveSpy;
            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0]).toStrictEqual(SIP_200); // response to the MESSAGE
          });

          it("her session state should be `established`", () => {
            expect(inviter.state).toBe(SessionState.Established);
          });

          it("his session state should be `established`", () => {
            expect(invitation.state).toBe(SessionState.Established);
          });
        });
      });
    });
  });

  // This group of tests is probably better covered in conjunction with testing REFER w/Replaces
  describe("INVITE with Replaces...", () => {
    beforeEach(async () => {
      target = bob.uri;
      bob.userAgent.delegate = {
        onInvite: (session): void => {
          invitation = session;
          invitationStateSpy = makeEmitterSpy(invitation.stateChange, bob.userAgent.getLogger("Bob"));
        }
      };
      inviter = new Inviter(alice.userAgent, target);
      inviterStateSpy = makeEmitterSpy(inviter.stateChange, alice.userAgent.getLogger("Alice"));
      await soon();
    });

    describe("Alice invite()", () => {
      beforeEach(() => {
        return inviter.invite().then(() => bob.transport.waitSent());
      });

      describe("Bob accept()", () => {
        beforeEach(() => {
          resetSpies();
          return invitation.accept().then(() => alice.transport.waitSent()); // ACK
        });

        it("her state should be `established`", () => {
          expect(inviter.state).toBe(SessionState.Established);
        });

        it("his state should be `established`", () => {
          expect(invitation.state).toBe(SessionState.Established);
        });

        describe("Carol invite() with Replaces to Alice...", () => {
          let carol: UserFake;
          let replacesInviter: Inviter;
          let replacesInvitation: Invitation;

          function resetSpies3(): void {
            resetSpies();
            carol.transportReceiveSpy.mockClear();
            carol.transportSendSpy.mockClear();
          }

          beforeEach(async () => {
            carol = await makeUserFake("carol", "example.com", "Carol");
            connectUserFake(alice, carol);
          });

          afterEach(async () => {
            return carol.userAgent.stop().then(() => expect(carol.isShutdown()).toBe(true));
          });

          describe("Replacing unknown session", () => {
            beforeEach(async () => {
              resetSpies3();
              alice.userAgent.delegate = {
                onInvite: (session): void => {
                  replacesInvitation = session;
                }
              };
              const callId = "unknown";
              const remoteTag = invitation.request.fromTag;
              const localTag = invitation.request.toTag;
              const replaces = `${callId};to-tag=${remoteTag};from-tag=${localTag}`;
              const options = {
                extraHeaders: ["Replaces: " + replaces]
              };
              replacesInviter = new Inviter(carol.userAgent, alice.uri, options);
              return replacesInviter.invite().catch(() => {
                return;
              });
            });

            it("Carol ua should send INVITE, ACK", () => {
              const spy = carol.transportSendSpy;
              expect(spy).toHaveBeenCalledTimes(2);
              expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
              expect(spy.mock.calls[1]).toStrictEqual(SIP_ACK);
            });

            it("Carol ua should receive 100, 481", () => {
              const spy = carol.transportReceiveSpy;
              expect(spy).toHaveBeenCalledTimes(2);
              expect(spy.mock.calls[0]).toStrictEqual(SIP_100);
              expect(spy.mock.calls[1]).toStrictEqual(SIP_481);
            });

            it("Carol state should be `terminated`", () => {
              expect(replacesInviter.state).toBe(SessionState.Terminated);
            });
          });

          describe("Replacing Bob's session", () => {
            beforeEach(async () => {
              resetSpies3();
              alice.userAgent.delegate = {
                onInvite: (session): void => {
                  replacesInvitation = session;
                }
              };
              const callId = invitation.request.callId;
              const remoteTag = invitation.request.fromTag;
              const localTag = invitation.request.toTag;
              const replaces = `${callId};to-tag=${remoteTag};from-tag=${localTag}`;
              const options = {
                extraHeaders: ["Replaces: " + replaces]
              };
              replacesInviter = new Inviter(carol.userAgent, alice.uri, options);
              return replacesInviter
                .invite()
                .then(() => alice.transport.waitSent()) // provisional response
                .catch(() => {
                  return;
                });
            });

            it("Carol state should be `establishing`", () => {
              expect(replacesInviter.state).toBe(SessionState.Establishing);
            });

            describe("Alice accept()", () => {
              beforeEach(async () => {
                return replacesInvitation.accept().then(() => carol.transport.waitSent()); // ACK
              });

              it("Carol ua should send INVITE, ACK", () => {
                const spy = carol.transportSendSpy;
                expect(spy).toHaveBeenCalledTimes(3);
                expect(spy.mock.calls[0]).toStrictEqual(SIP_INVITE);
                expect(spy.mock.calls[1]).toStrictEqual(SIP_404); // To the BYE to Bob, we get a copy
                expect(spy.mock.calls[2]).toStrictEqual(SIP_ACK);
              });

              it("Carol ua should receive 100, 180, 200", () => {
                const spy = carol.transportReceiveSpy;
                expect(spy).toHaveBeenCalledTimes(4);
                expect(spy.mock.calls[0]).toStrictEqual(SIP_100);
                expect(spy.mock.calls[1]).toStrictEqual(SIP_180);
                expect(spy.mock.calls[2]).toStrictEqual(SIP_200);
                expect(spy.mock.calls[3]).toStrictEqual(SIP_BYE); // This is to Bob, but we get a copy
              });

              it("Carol state should be established and stable", () => {
                if (!replacesInviter.dialog) {
                  expect.fail("Session dialog undefined");
                }
                expect(replacesInviter.state).toBe(SessionState.Established);
                expect(replacesInviter.dialog.signalingState).toStrictEqual(SignalingState.Stable);
              });

              it("Alice state to be established and stable", () => {
                if (!replacesInvitation.dialog) {
                  expect.fail("Session dialog undefined");
                }
                expect(replacesInvitation.state).toBe(SessionState.Established);
                expect(replacesInvitation.dialog.signalingState).toStrictEqual(SignalingState.Stable);
              });

              it("Alice to Bob state should be terminated", () => {
                expect(inviter.state).toBe(SessionState.Terminated);
                expect(invitation.state).toBe(SessionState.Terminated);
              });
            });
          });
        });
      });
    });
  });
});
