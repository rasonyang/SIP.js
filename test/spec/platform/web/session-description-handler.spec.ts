import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { Logger } from "../../../../lib/core/index.js";
import {
  defaultSessionDescriptionHandlerFactory,
  SessionDescriptionHandler,
  SessionDescriptionHandlerOptions,
  SessionManager
} from "../../../../lib/platform/web/index.js";
import { BodyAndContentType, Session, UserAgent } from "../../../../lib/index.js";
import { TransportFake } from "../../../support/api/transport-fake.js";
import { fakeMediaStreamFactory, localIceOptions } from "../../../support/platform/web/fake-media.js";

interface FieldMatcher {
  asymmetricMatch: (body: string) => boolean;
  toString: () => string;
}

const splitFields = (body: string): Array<string> => body.split(/\r?\n/);

const atLeastOneField = (startsWith: string): FieldMatcher => {
  return {
    asymmetricMatch: function (body: string): boolean {
      const fields = splitFields(body);
      return fields.filter((field) => field.startsWith(startsWith)).length >= 1;
    },
    toString: function (): string {
      return "<atLeastOneField: " + startsWith + ">";
    }
  };
};

const exactlyTwoField = (startsWith: string): FieldMatcher => {
  return {
    asymmetricMatch: function (body: string): boolean {
      const fields = splitFields(body);
      return fields.filter((field) => field.startsWith(startsWith)).length === 2;
    },
    toString: function (): string {
      return "<exactlyOneField: " + startsWith + ">";
    }
  };
};

const exactlyOneField = (startsWith: string): FieldMatcher => {
  return {
    asymmetricMatch: function (body: string): boolean {
      const fields = splitFields(body);
      return fields.filter((field) => field.startsWith(startsWith)).length === 1;
    },
    toString: function (): string {
      return "<exactlyOneField: " + startsWith + ">";
    }
  };
};

const exactlyZeroField = (startsWith: string): FieldMatcher => {
  return {
    asymmetricMatch: function (body: string): boolean {
      const fields = splitFields(body);
      return fields.filter((field) => field.startsWith(startsWith)).length === 0;
    },
    toString: function (): string {
      return "<exactlyZeroField: " + startsWith + ">";
    }
  };
};

// Found a little info on WebRTC test which might be helpful, so for reference...
// https://testrtc.com/manipulating-getusermedia-available-devices/
// http://webrtc.github.io/webrtc-org/testing/

// We're using default SessionDescriptionHandlerFactory, with media which needs no device
const sessionDescriptionHandlerFactory = defaultSessionDescriptionHandlerFactory(fakeMediaStreamFactory);

// A console logger
const logger = console as unknown as Logger;

// This is a fake Session with a console Logger to provide to the SessionDescriptionHandlerFactory.
// Currently the default factory only uses the following properties, so the hacks "works".
const session = {
  userAgent: {
    getLogger: (): Logger => logger
  } as unknown as UserAgent
} as Session;

// Helper class for testing the timeout on waiting for ICE to complete
class SessionDescriptionHandlerTimeoutTest extends SessionDescriptionHandler {
  public sessionDescription: RTCSessionDescriptionInit | undefined;
  public waitForIceGatheringCompleteTimedOut = false;
  public onWaitForIceGatheringComplete: (() => void) | undefined;

  protected waitForIceGatheringComplete(restart?: boolean, timeout?: number): Promise<void> {
    const complete = super.waitForIceGatheringComplete(restart, timeout);
    this.onWaitForIceGatheringComplete && this.onWaitForIceGatheringComplete();
    return complete;
  }

  protected getLocalSessionDescription(): Promise<RTCSessionDescription> {
    this.logger.debug("SessionDescriptionHandlerTimeoutTest.getLocalSessionDescription");
    this.waitForIceGatheringCompleteTimedOut = true; // ICE never started, so we will always have timed out if we get here
    if (this._peerConnection === undefined) {
      return Promise.reject(new Error("Peer connection closed."));
    }
    if (this.sessionDescription === undefined) {
      throw new Error("Session description undefined.");
    }
    return super
      .setLocalSessionDescription(this.sessionDescription) // set the local description now to avoid follow along errors
      .then(() => super.getLocalSessionDescription());
  }

  protected setLocalSessionDescription(sessionDescription: RTCSessionDescriptionInit): Promise<void> {
    this.logger.debug("SessionDescriptionHandlerTimeoutTest.setLocalSessionDescription");
    if (this._peerConnection === undefined) {
      return Promise.reject(new Error("Peer connection closed."));
    }
    this.sessionDescription = sessionDescription; // store this away so we can use it later
    return Promise.resolve(); // just return so ICE never starts
  }
}

describe("Web SessionDescriptionHandler", () => {
  describe("defaults", () => {
    // Only reads the configuration: without an offer nothing asks the server.
    it("the peer connection has the STUN server", () => {
      const sdh = defaultSessionDescriptionHandlerFactory()(session) as SessionDescriptionHandler;
      const urls = sdh.peerConnection?.getConfiguration().iceServers?.map((server) => server.urls);
      expect(urls).toStrictEqual([["stun:stun.l.google.com:19302"]]);
      sdh.close();
    });

    // The only test with the microphone of the browser. All others use the fake media, which need no device.
    it("a call of the SessionManager sends the audio of the microphone", async () => {
      const getUserMedia = vi.spyOn(navigator.mediaDevices, "getUserMedia");
      const manager = new SessionManager("wss://example.com", {
        aor: "sip:alice@example.com",
        userAgentOptions: {
          transportConstructor: TransportFake,
          sessionDescriptionHandlerFactoryOptions: localIceOptions
        }
      });
      await manager.connect();
      const call = await manager.call("sip:bob@example.com");
      expect(getUserMedia.mock.calls).toStrictEqual([[{ audio: true, video: false }]]);
      const microphone: MediaStream = await getUserMedia.mock.results[0].value;
      const { peerConnection } = call.sessionDescriptionHandler as SessionDescriptionHandler;
      expect(peerConnection?.getSenders().map((sender) => sender.track?.id)).toStrictEqual(
        microphone.getTracks().map((track) => track.id)
      );
      expect(microphone.getTracks().map((track) => track.readyState)).toStrictEqual(["live"]);
      await manager.disconnect();
    });
  });

  describe("ICE Gathering Timeout Tests", () => {
    let sdh: SessionDescriptionHandlerTimeoutTest;

    /** Calls getDescription() and, once it waits for ICE gathering, lets 4500 ms pass to see if that times out. */
    async function getDescription(options?: SessionDescriptionHandlerOptions): Promise<void> {
      const waiting = new Promise<void>((resolve) => (sdh.onWaitForIceGatheringComplete = resolve));
      let description: Promise<unknown>;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
      try {
        description = sdh.getDescription(options);
        await Promise.race([waiting, description]);
        vi.advanceTimersByTime(4500);
      } finally {
        vi.useRealTimers();
      }
      // If it timed out, getLocalSessionDescription() is called before the next task.
      await new Promise((resolve) => setTimeout(resolve));
      if (sdh.waitForIceGatheringCompleteTimedOut) {
        await description;
      }
    }

    describe("default configuration", () => {
      beforeEach(async () => {
        sdh = new SessionDescriptionHandlerTimeoutTest(logger, fakeMediaStreamFactory);
        await getDescription();
      });

      afterEach(() => {
        sdh.close();
      });

      it("waiting for ICE gathering should not timeout", () => {
        expect(sdh.waitForIceGatheringCompleteTimedOut).toBe(false);
      });
    });

    describe("timeout passed via configuration", () => {
      beforeEach(async () => {
        sdh = new SessionDescriptionHandlerTimeoutTest(logger, fakeMediaStreamFactory, {
          iceGatheringTimeout: 50
        });
        await getDescription();
      });

      afterEach(() => {
        sdh.close();
      });

      it("waiting for ICE gathering should timeout", () => {
        expect(sdh.waitForIceGatheringCompleteTimedOut).toBe(true);
      });
    });

    describe("timeout passed via configuration - zero timeout", () => {
      beforeEach(async () => {
        sdh = new SessionDescriptionHandlerTimeoutTest(logger, fakeMediaStreamFactory, {
          iceGatheringTimeout: 0
        });
        await getDescription();
      });

      afterEach(() => {
        sdh.close();
      });

      it("waiting for ICE gathering should not timeout", () => {
        expect(sdh.waitForIceGatheringCompleteTimedOut).toBe(false);
      });
    });

    describe("timeout passed via getDescription()", () => {
      beforeEach(async () => {
        sdh = new SessionDescriptionHandlerTimeoutTest(logger, fakeMediaStreamFactory);
        await getDescription({ iceGatheringTimeout: 50 });
      });

      afterEach(() => {
        sdh.close();
      });

      it("waiting for ICE gathering should timeout", () => {
        expect(sdh.waitForIceGatheringCompleteTimedOut).toBe(true);
      });
    });

    describe("timeout passed via getDescription() - zero timeout", () => {
      beforeEach(async () => {
        sdh = new SessionDescriptionHandlerTimeoutTest(logger, fakeMediaStreamFactory);
        await getDescription({ iceGatheringTimeout: 0 });
      });

      afterEach(() => {
        sdh.close();
      });

      it("waiting for ICE gathering should not timeout", () => {
        expect(sdh.waitForIceGatheringCompleteTimedOut).toBe(false);
      });
    });

    describe("timeout passed via configuration and via getDescription, getDescription wins - without test timeout", () => {
      beforeEach(async () => {
        sdh = new SessionDescriptionHandlerTimeoutTest(logger, fakeMediaStreamFactory, {
          iceGatheringTimeout: 6000 // longer than the 4500 ms which pass
        });
        await getDescription({ iceGatheringTimeout: 50 });
      });

      afterEach(() => {
        sdh.close();
      });

      it("waiting for ICE gathering should timeout", () => {
        expect(sdh.waitForIceGatheringCompleteTimedOut).toBe(true);
      });
    });

    describe("timeout passed via configuration and via getDescription, getDescription wins - with test timeout", () => {
      beforeEach(async () => {
        sdh = new SessionDescriptionHandlerTimeoutTest(logger, fakeMediaStreamFactory, {
          iceGatheringTimeout: 50
        });
        await getDescription({ iceGatheringTimeout: 6000 }); // longer than the 4500 ms which pass
      });

      afterEach(() => {
        sdh.close();
      });

      it("waiting for ICE gathering should not timeout", () => {
        expect(sdh.waitForIceGatheringCompleteTimedOut).toBe(false);
      });
    });

    describe("timeout passed via configuration and via getDescription, getDescription wins - zero timeout", () => {
      beforeEach(async () => {
        sdh = new SessionDescriptionHandlerTimeoutTest(logger, fakeMediaStreamFactory, {
          iceGatheringTimeout: 6000 // longer than the 4500 ms which pass
        });
        await getDescription({ iceGatheringTimeout: 0 });
      });

      afterEach(() => {
        sdh.close();
      });

      it("waiting for ICE gathering should not timeout", () => {
        expect(sdh.waitForIceGatheringCompleteTimedOut).toBe(false);
      });
    });
  });

  describe("Interop Tests", () => {
    let sdh1: SessionDescriptionHandler;
    let sdh1LocalOnAddTrackSpy: Mock;
    let sdh1LocalOnRemoveTrackSpy: Mock;
    let sdh1RemoteOnAddTrackSpy: Mock;
    let sdh1RemoteOnRemoveTrackSpy: Mock;
    let sdh2: SessionDescriptionHandler;
    let sdh2LocalOnAddTrackSpy: Mock;
    let sdh2LocalOnRemoveTrackSpy: Mock;
    let sdh2RemoteOnAddTrackSpy: Mock;
    let sdh2RemoteOnRemoveTrackSpy: Mock;

    const resetSpies = (): void => {
      sdh1LocalOnAddTrackSpy.mockClear();
      sdh1LocalOnRemoveTrackSpy.mockClear();
      sdh1RemoteOnAddTrackSpy.mockClear();
      sdh1RemoteOnRemoveTrackSpy.mockClear();
      sdh2LocalOnAddTrackSpy.mockClear();
      sdh2LocalOnRemoveTrackSpy.mockClear();
      sdh2RemoteOnAddTrackSpy.mockClear();
      sdh2RemoteOnRemoveTrackSpy.mockClear();
    };

    beforeEach(() => {
      sdh1 = sessionDescriptionHandlerFactory(session, localIceOptions);
      sdh1LocalOnAddTrackSpy = vi.fn();
      sdh1LocalOnRemoveTrackSpy = vi.fn();
      sdh1RemoteOnAddTrackSpy = vi.fn();
      sdh1RemoteOnRemoveTrackSpy = vi.fn();
      sdh1.localMediaStream.onaddtrack = sdh1LocalOnAddTrackSpy;
      sdh1.localMediaStream.onremovetrack = sdh1LocalOnRemoveTrackSpy;
      sdh1.remoteMediaStream.onaddtrack = sdh1RemoteOnAddTrackSpy;
      sdh1.remoteMediaStream.onremovetrack = sdh1RemoteOnRemoveTrackSpy;

      sdh2 = sessionDescriptionHandlerFactory(session, localIceOptions);
      sdh2LocalOnAddTrackSpy = vi.fn();
      sdh2LocalOnRemoveTrackSpy = vi.fn();
      sdh2RemoteOnAddTrackSpy = vi.fn();
      sdh2RemoteOnRemoveTrackSpy = vi.fn();
      sdh2.localMediaStream.onaddtrack = sdh2LocalOnAddTrackSpy;
      sdh2.localMediaStream.onremovetrack = sdh2LocalOnRemoveTrackSpy;
      sdh2.remoteMediaStream.onaddtrack = sdh2RemoteOnAddTrackSpy;
      sdh2.remoteMediaStream.onremovetrack = sdh2RemoteOnRemoveTrackSpy;
    });

    afterEach(() => {
      sdh1.close();
      sdh2.close();
    });

    it("peer connection should not be undefined", () => {
      expect(sdh1.peerConnection).not.toBe(undefined);
      expect(sdh2.peerConnection).not.toBe(undefined);
    });

    it("signaling state should be stable", () => {
      expect(sdh1.peerConnection?.signalingState).toBe("stable");
      expect(sdh2.peerConnection?.signalingState).toBe("stable");
    });

    describe("close", () => {
      beforeEach(() => {
        resetSpies();
        sdh1.close();
        sdh2.close();
      });

      it("peer connection should be undefined", () => {
        expect(sdh1.peerConnection).toBe(undefined);
        expect(sdh2.peerConnection).toBe(undefined);
      });
    });

    describe("sdh1 getDescription close race", () => {
      let error: Error | undefined;

      beforeEach(async () => {
        resetSpies();
        return new Promise<void>((resolve) => {
          sdh1.getDescription().catch((e: Error) => {
            error = e;
            resolve();
          });
          sdh1.close();
        });
      });

      it("peer connection should be undefined", () => {
        expect(sdh1.peerConnection).toBe(undefined);
      });

      it("error should be instance of Error", () => {
        expect(error instanceof Error).toBe(true);
      });
    });

    describe("sdh1 getDescription", () => {
      let offer: BodyAndContentType | undefined;
      let answer: BodyAndContentType | undefined;

      beforeEach(async () => {
        resetSpies();
        offer = undefined;
        return sdh1.getDescription().then((description) => {
          offer = description;
        });
      });

      it("offer was created", () => {
        if (!offer) {
          expect.fail("Offer undefined");
        }
        expect(offer.body).not.toBe("");
        expect(offer.contentType).toBe("application/sdp");
      });

      it("offer has one m=audio and zero m=video", () => {
        if (!offer) {
          expect.fail("Offer undefined");
        }
        expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
        expect(offer.body).toStrictEqual(exactlyZeroField("m=video"));
      });

      it("offer has one a=sendrecv", () => {
        if (!offer) {
          expect.fail("Offer undefined");
        }
        expect(offer.body).toStrictEqual(exactlyOneField("a=sendrecv"));
      });

      it("offer has at least one a=candidate", () => {
        if (!offer) {
          expect.fail("Offer undefined");
        }
        expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
      });

      it("hasDescription should be true", () => {
        expect(offer).not.toBe(undefined);
        if (offer) {
          expect(sdh1.hasDescription(offer.contentType)).toBe(true);
        }
      });

      it("signaling state should be have-local-offer", () => {
        expect(sdh1.peerConnection?.signalingState).toBe("have-local-offer");
      });

      it("transceiver direction should be sendrecv", () => {
        const transceivers = sdh1.peerConnection?.getTransceivers();
        if (!transceivers) {
          expect.fail("Transceivers undefined");
        }
        expect(transceivers.length).toBe(1);
        expect(transceivers[0].direction).toBe("sendrecv");
      });

      it("local media stream state", () => {
        expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(1);
        expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
      });

      it("remote media stream state", () => {
        expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
        expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
      });

      describe("sdh2 setDescription close race", () => {
        let error: Error | undefined;

        beforeEach(async () => {
          resetSpies();
          return new Promise<void>((resolve) => {
            if (!offer) {
              throw new Error("Offer undefined.");
            }
            sdh2.setDescription(offer.body).catch((e: Error) => {
              error = e;
              resolve();
            });
            sdh2.close();
          });
        });

        it("peer connection should be undefined", () => {
          expect(sdh2.peerConnection).toBe(undefined);
        });

        it("error should be instance of Error", () => {
          expect(error instanceof Error).toBe(true);
        });
      });

      describe("sdh2 setDescription", () => {
        beforeEach(async () => {
          resetSpies();
          if (!offer) {
            throw new Error("Offer undefined.");
          }
          return sdh2.setDescription(offer.body);
        });

        it("signaling state have-remote-offer", () => {
          expect(sdh2.peerConnection?.signalingState).toBe("have-remote-offer");
        });

        it("local media stream state", () => {
          expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(1);
          expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
        });

        it("remote media stream state", () => {
          expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(1);
          expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
        });

        describe("sdh2 getDescription", () => {
          beforeEach(async () => {
            resetSpies();
            answer = undefined;
            return sdh2.getDescription().then((description) => {
              answer = description;
            });
          });

          it("answer was created", () => {
            if (!answer) {
              expect.fail("Answer undefined");
            }
            expect(answer.body).not.toBe("");
            expect(answer.contentType).toBe("application/sdp");
          });

          it("answer has one m=audio and zero m=video", () => {
            if (!answer) {
              expect.fail("Answer undefined");
            }
            expect(answer.body).toStrictEqual(exactlyOneField("m=audio"));
            expect(answer.body).toStrictEqual(exactlyZeroField("m=video"));
          });

          it("answer has one a=sendrecv", () => {
            if (!answer) {
              expect.fail("Answer undefined");
            }
            expect(answer.body).toStrictEqual(exactlyOneField("a=sendrecv"));
          });

          it("answer has at least one a=candidate", () => {
            if (!answer) {
              expect.fail("Answer undefined");
            }
            expect(answer.body).toStrictEqual(atLeastOneField("a=candidate"));
          });

          it("hasDescription should be true", () => {
            expect(answer).not.toBe(undefined);
            if (answer) {
              expect(sdh2.hasDescription(answer.contentType)).toBe(true);
            }
          });

          it("signaling state should be stable", () => {
            expect(sdh2.peerConnection?.signalingState).toBe("stable");
          });

          it("transceiver direction should be sendrecv", () => {
            const transceivers = sdh2.peerConnection?.getTransceivers();
            if (!transceivers) {
              expect.fail("Transceivers undefined");
            }
            expect(transceivers.length).toBe(1);
            expect(transceivers[0].direction).toBe("sendrecv");
          });

          it("local media stream state", () => {
            expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
            expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
          });

          it("remote media stream state", () => {
            expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
            expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
          });

          describe("sdh1 setDescription", () => {
            beforeEach(async () => {
              resetSpies();
              if (!answer) {
                throw new Error("Answer undefined.");
              }
              return sdh1.setDescription(answer.body).then(() => {
                // Wait until both ends are reporting connected otherwise things
                // may not yet work as expected (sending DTMF for example).
                return new Promise<void>((resolve) => {
                  const resolveIfConnected = (): void => {
                    if (
                      sdh1.peerConnection?.connectionState === "connected" &&
                      sdh2.peerConnection?.connectionState === "connected"
                    ) {
                      resolve();
                    }
                  };
                  resolveIfConnected();
                  sdh1.peerConnectionDelegate = {
                    onconnectionstatechange: (): void => {
                      resolveIfConnected();
                    }
                  };
                  sdh2.peerConnectionDelegate = {
                    onconnectionstatechange: (): void => {
                      resolveIfConnected();
                    }
                  };
                });
              });
            });

            it("signaling state should be stable", () => {
              expect(sdh1.peerConnection?.signalingState).toBe("stable");
            });

            it("transceiver direction should be sendrecv", () => {
              const transceivers = sdh1.peerConnection?.getTransceivers();
              if (!transceivers) {
                expect.fail("Transceivers undefined");
              }
              expect(transceivers.length).toBe(1);
              expect(transceivers[0].direction).toBe("sendrecv");
            });

            it("local media stream state", () => {
              expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
              expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
            });

            it("remote media stream state", () => {
              expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(1);
              expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
            });

            describe("sdh1 getDescription - audio with constraints change", () => {
              beforeEach(async () => {
                resetSpies();
                offer = undefined;
                return sdh1
                  .getDescription({
                    constraints: {
                      audio: {
                        noiseSuppression: true
                      }
                    }
                  })
                  .then((description) => {
                    offer = description;
                  });
              });

              it("offer was created", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).not.toBe("");
                expect(offer.contentType).toBe("application/sdp");
              });

              it("offer has one m=audio and zero m=video", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                expect(offer.body).toStrictEqual(exactlyZeroField("m=video"));
              });

              it("offer has at least one a=candidate", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
              });

              it("local media stream state", () => {
                expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(1);
                expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(1);
              });

              it("remote media stream state", () => {
                expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
              });
            });

            describe("sdh1 getDescription - audio with ice restart", () => {
              beforeEach(async () => {
                resetSpies();
                offer = undefined;
                return sdh1
                  .getDescription({
                    constraints: {
                      audio: true
                    },
                    offerOptions: {
                      iceRestart: true
                    }
                  })
                  .then((description) => {
                    offer = description;
                  });
              });

              it("offer was created", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).not.toBe("");
                expect(offer.contentType).toBe("application/sdp");
              });

              it("offer has one m=audio and zero m=video", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                expect(offer.body).toStrictEqual(exactlyZeroField("m=video"));
              });

              it("offer has at least one a=candidate", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
              });

              it("local media stream state", () => {
                expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
              });

              it("remote media stream state", () => {
                expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
              });
            });

            describe("sdh1 getDescription - audio (no change)", () => {
              beforeEach(async () => {
                resetSpies();
                offer = undefined;
                return sdh1
                  .getDescription({
                    constraints: {
                      audio: true
                    }
                  })
                  .then((description) => {
                    offer = description;
                  });
              });

              it("offer was created", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).not.toBe("");
                expect(offer.contentType).toBe("application/sdp");
              });

              it("offer has one m=audio and zero m=video", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                expect(offer.body).toStrictEqual(exactlyZeroField("m=video"));
              });

              it("offer has at least one a=candidate", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
              });

              it("local media stream state", () => {
                expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
              });

              it("remote media stream state", () => {
                expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
              });

              describe("sdh2 setDescription", () => {
                beforeEach(async () => {
                  resetSpies();
                  if (!offer) {
                    throw new Error("Offer undefined.");
                  }
                  return sdh2.setDescription(offer.body);
                });

                it("signaling state have-remote-offer", () => {
                  expect(sdh2.peerConnection?.signalingState).toBe("have-remote-offer");
                });

                it("local media stream state", () => {
                  expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                  expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                });

                it("remote media stream state", () => {
                  expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                  expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                });

                describe("sdh2 getDescription", () => {
                  beforeEach(async () => {
                    resetSpies();
                    answer = undefined;
                    return sdh2.getDescription().then((description) => {
                      answer = description;
                    });
                  });

                  it("answer was created", () => {
                    if (!answer) {
                      expect.fail("Answer undefined");
                    }
                    expect(answer.body).not.toBe("");
                    expect(answer.contentType).toBe("application/sdp");
                  });

                  it("hasDescription should be true", () => {
                    expect(answer).not.toBe(undefined);
                    if (answer) {
                      expect(sdh2.hasDescription(answer.contentType)).toBe(true);
                    }
                  });

                  it("signaling state should be stable", () => {
                    expect(sdh2.peerConnection?.signalingState).toBe("stable");
                  });

                  it("local media stream state", () => {
                    expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                    expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                  });

                  it("remote media stream state", () => {
                    expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                    expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                  });

                  describe("sdh1 setDescription", () => {
                    beforeEach(async () => {
                      resetSpies();
                      if (!answer) {
                        throw new Error("Answer undefined.");
                      }
                      return sdh1.setDescription(answer.body);
                    });

                    it("signaling state should be stable", () => {
                      expect(sdh1.peerConnection?.signalingState).toBe("stable");
                    });

                    it("local media stream state", () => {
                      expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                      expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                    });

                    it("remote media stream state", () => {
                      expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                      expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                    });
                  });
                });
              });
            });

            describe("sdh1 getDescription - audio hold", () => {
              beforeEach(async () => {
                resetSpies();
                offer = undefined;
                return sdh1
                  .getDescription({
                    constraints: {
                      audio: true
                    },
                    hold: true
                  })
                  .then((description) => {
                    offer = description;
                  });
              });

              it("offer was created", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).not.toBe("");
                expect(offer.contentType).toBe("application/sdp");
              });

              it("offer has one m=audio and zero m=video", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                expect(offer.body).toStrictEqual(exactlyZeroField("m=video"));
              });

              it("offer has one a=sendonly", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(exactlyOneField("a=sendonly"));
              });

              it("offer has at least one a=candidate", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
              });

              it("transceiver direction should be sendonly", () => {
                const transceivers = sdh1.peerConnection?.getTransceivers();
                if (!transceivers) {
                  expect.fail("Transceivers undefined");
                }
                expect(transceivers.length).toBe(1);
                expect(transceivers[0].direction).toBe("sendonly");
              });

              it("local media stream state", () => {
                expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
              });

              it("remote media stream state", () => {
                expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
              });

              describe("sdh2 setDescription", () => {
                beforeEach(async () => {
                  resetSpies();
                  if (!offer) {
                    throw new Error("Offer undefined.");
                  }
                  return sdh2.setDescription(offer.body);
                });

                it("signaling state have-remote-offer", () => {
                  expect(sdh2.peerConnection?.signalingState).toBe("have-remote-offer");
                });

                it("local media stream state", () => {
                  expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                  expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                });

                it("remote media stream state", () => {
                  expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                  expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                });

                describe("sdh2 getDescription", () => {
                  beforeEach(async () => {
                    resetSpies();
                    answer = undefined;
                    return sdh2.getDescription().then((description) => {
                      answer = description;
                    });
                  });

                  it("answer was created", () => {
                    if (!answer) {
                      expect.fail("Answer undefined");
                    }
                    expect(answer.body).not.toBe("");
                    expect(answer.contentType).toBe("application/sdp");
                  });

                  it("answer has one a=recvonly", () => {
                    if (!answer) {
                      expect.fail("Answer undefined");
                    }
                    expect(answer.body).toStrictEqual(exactlyOneField("a=recvonly"));
                  });

                  it("hasDescription should be true", () => {
                    expect(answer).not.toBe(undefined);
                    if (answer) {
                      expect(sdh2.hasDescription(answer.contentType)).toBe(true);
                    }
                  });

                  it("signaling state should be stable", () => {
                    expect(sdh2.peerConnection?.signalingState).toBe("stable");
                  });

                  it("transceiver direction should be recvonly", () => {
                    const transceivers = sdh2.peerConnection?.getTransceivers();
                    if (!transceivers) {
                      expect.fail("Transceivers undefined");
                    }
                    expect(transceivers.length).toBe(1);
                    expect(transceivers[0].direction).toBe("recvonly");
                  });

                  it("local media stream state", () => {
                    expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                    expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                  });

                  it("remote media stream state", () => {
                    expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                    expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                  });

                  describe("sdh1 setDescription", () => {
                    beforeEach(async () => {
                      resetSpies();
                      if (!answer) {
                        throw new Error("Answer undefined.");
                      }
                      return sdh1.setDescription(answer.body);
                    });

                    it("signaling state should be stable", () => {
                      expect(sdh1.peerConnection?.signalingState).toBe("stable");
                    });

                    it("transceiver direction should be sendonly", () => {
                      const transceivers = sdh1.peerConnection?.getTransceivers();
                      if (!transceivers) {
                        expect.fail("Transceivers undefined");
                      }
                      expect(transceivers.length).toBe(1);
                      expect(transceivers[0].direction).toBe("sendonly");
                    });

                    it("local media stream state", () => {
                      expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                      expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                    });

                    it("remote media stream state", () => {
                      expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                      expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                    });

                    describe("sdh1 getDescription - audio unhold", () => {
                      beforeEach(async () => {
                        resetSpies();
                        offer = undefined;
                        return sdh1
                          .getDescription({
                            constraints: {
                              audio: true
                            },
                            hold: false
                          })
                          .then((description) => {
                            offer = description;
                          });
                      });

                      it("offer was created", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).not.toBe("");
                        expect(offer.contentType).toBe("application/sdp");
                      });

                      it("offer has one m=audio and zero m=video", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                        expect(offer.body).toStrictEqual(exactlyZeroField("m=video"));
                      });

                      it("offer has one a=sendrecv", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(exactlyOneField("a=sendrecv"));
                      });

                      it("offer has at least one a=candidate", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
                      });

                      it("transceiver direction should be sendrecv", () => {
                        const transceivers = sdh1.peerConnection?.getTransceivers();
                        if (!transceivers) {
                          expect.fail("Transceivers undefined");
                        }
                        expect(transceivers.length).toBe(1);
                        expect(transceivers[0].direction).toBe("sendrecv");
                      });

                      it("local media stream state", () => {
                        expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                        expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                      });

                      it("remote media stream state", () => {
                        expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                        expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                      });

                      describe("sdh2 setDescription", () => {
                        beforeEach(async () => {
                          resetSpies();
                          if (!offer) {
                            throw new Error("Offer undefined.");
                          }
                          return sdh2.setDescription(offer.body);
                        });

                        it("signaling state have-remote-offer", () => {
                          expect(sdh2.peerConnection?.signalingState).toBe("have-remote-offer");
                        });

                        it("local media stream state", () => {
                          expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                          expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                        });

                        it("remote media stream state", () => {
                          expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                          expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                        });

                        describe("sdh2 getDescription", () => {
                          beforeEach(async () => {
                            resetSpies();
                            answer = undefined;
                            return sdh2.getDescription().then((description) => {
                              answer = description;
                            });
                          });

                          it("answer was created", () => {
                            if (!answer) {
                              expect.fail("Answer undefined");
                            }
                            expect(answer.body).not.toBe("");
                            expect(answer.contentType).toBe("application/sdp");
                          });

                          it("answer has one a=sendrecv", () => {
                            if (!answer) {
                              expect.fail("Answer undefined");
                            }
                            expect(answer.body).toStrictEqual(exactlyOneField("a=sendrecv"));
                          });

                          it("hasDescription should be true", () => {
                            expect(answer).not.toBe(undefined);
                            if (answer) {
                              expect(sdh2.hasDescription(answer.contentType)).toBe(true);
                            }
                          });

                          it("signaling state should be stable", () => {
                            expect(sdh2.peerConnection?.signalingState).toBe("stable");
                          });

                          it("transceiver direction should be sendrecv", () => {
                            const transceivers = sdh2.peerConnection?.getTransceivers();
                            if (!transceivers) {
                              expect.fail("Transceivers undefined");
                            }
                            expect(transceivers.length).toBe(1);
                            expect(transceivers[0].direction).toBe("sendrecv");
                          });

                          it("local media stream state", () => {
                            expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                            expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                          });

                          it("remote media stream state", () => {
                            expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                            expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                          });

                          describe("sdh1 setDescription", () => {
                            beforeEach(async () => {
                              resetSpies();
                              if (!answer) {
                                throw new Error("Answer undefined.");
                              }
                              return sdh1.setDescription(answer.body);
                            });

                            it("signaling state should be stable", () => {
                              expect(sdh1.peerConnection?.signalingState).toBe("stable");
                            });

                            it("transceiver direction should be sendrecv", () => {
                              const transceivers = sdh1.peerConnection?.getTransceivers();
                              if (!transceivers) {
                                expect.fail("Transceivers undefined");
                              }
                              expect(transceivers.length).toBe(1);
                              expect(transceivers[0].direction).toBe("sendrecv");
                            });

                            it("local media stream state", () => {
                              expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                              expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                            });

                            it("remote media stream state", () => {
                              expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                              expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                            });
                          });
                        });
                      });
                    });

                    describe("sdh2 getDescription - audio hold", () => {
                      beforeEach(async () => {
                        resetSpies();
                        offer = undefined;
                        return sdh2
                          .getDescription({
                            constraints: {
                              audio: true
                            },
                            hold: true
                          })
                          .then((description) => {
                            offer = description;
                          });
                      });

                      it("offer was created", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).not.toBe("");
                        expect(offer.contentType).toBe("application/sdp");
                      });

                      it("offer has one m=audio and zero m=video", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                        expect(offer.body).toStrictEqual(exactlyZeroField("m=video"));
                      });

                      it("offer has one a=inactive", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(exactlyOneField("a=inactive"));
                      });

                      it("offer has at least one a=candidate", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
                      });

                      it("transceiver direction should be inactive", () => {
                        const transceivers = sdh2.peerConnection?.getTransceivers();
                        if (!transceivers) {
                          expect.fail("Transceivers undefined");
                        }
                        expect(transceivers.length).toBe(1);
                        expect(transceivers[0].direction).toBe("inactive");
                      });

                      it("local media stream state", () => {
                        expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                        expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                      });

                      it("remote media stream state", () => {
                        expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                        expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                      });

                      describe("sdh1 setDescription", () => {
                        beforeEach(async () => {
                          resetSpies();
                          if (!offer) {
                            throw new Error("Offer undefined.");
                          }
                          return sdh1.setDescription(offer.body);
                        });

                        it("signaling state have-remote-offer", () => {
                          expect(sdh1.peerConnection?.signalingState).toBe("have-remote-offer");
                        });

                        it("local media stream state", () => {
                          expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                          expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                        });

                        it("remote media stream state", () => {
                          expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                          expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                        });

                        describe("sdh1 getDescription", () => {
                          beforeEach(async () => {
                            resetSpies();
                            answer = undefined;
                            return sdh1.getDescription().then((description) => {
                              answer = description;
                            });
                          });

                          it("answer was created", () => {
                            if (!answer) {
                              expect.fail("Answer undefined");
                            }
                            expect(answer.body).not.toBe("");
                            expect(answer.contentType).toBe("application/sdp");
                          });

                          it("answer has one a=inactive", () => {
                            if (!answer) {
                              expect.fail("Answer undefined");
                            }
                            expect(answer.body).toStrictEqual(exactlyOneField("a=inactive"));
                          });

                          it("hasDescription should be true", () => {
                            expect(answer).not.toBe(undefined);
                            if (answer) {
                              expect(sdh1.hasDescription(answer.contentType)).toBe(true);
                            }
                          });

                          it("signaling state should be stable", () => {
                            expect(sdh1.peerConnection?.signalingState).toBe("stable");
                          });

                          it("transceiver direction should be inactive", () => {
                            const transceivers = sdh1.peerConnection?.getTransceivers();
                            if (!transceivers) {
                              expect.fail("Transceivers undefined");
                            }
                            expect(transceivers.length).toBe(1);
                            expect(transceivers[0].direction).toBe("inactive");
                          });

                          it("local media stream state", () => {
                            expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                            expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                          });

                          it("remote media stream state", () => {
                            expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                            expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                          });

                          describe("sdh2 setDescription", () => {
                            beforeEach(async () => {
                              resetSpies();
                              if (!answer) {
                                throw new Error("Answer undefined.");
                              }
                              return sdh2.setDescription(answer.body);
                            });

                            it("signaling state should be stable", () => {
                              expect(sdh2.peerConnection?.signalingState).toBe("stable");
                            });

                            it("transceiver direction should be inactive", () => {
                              const transceivers = sdh2.peerConnection?.getTransceivers();
                              if (!transceivers) {
                                expect.fail("Transceivers undefined");
                              }
                              expect(transceivers.length).toBe(1);
                              expect(transceivers[0].direction).toBe("inactive");
                            });

                            it("local media stream state", () => {
                              expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                              expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                            });

                            it("remote media stream state", () => {
                              expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                              expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                            });

                            describe("sdh2 getDescription - audio unhold", () => {
                              beforeEach(async () => {
                                resetSpies();
                                offer = undefined;
                                return sdh2
                                  .getDescription({
                                    constraints: {
                                      audio: true
                                    },
                                    hold: false
                                  })
                                  .then((description) => {
                                    offer = description;
                                  });
                              });

                              it("offer was created", () => {
                                if (!offer) {
                                  expect.fail("Offer undefined");
                                }
                                expect(offer.body).not.toBe("");
                                expect(offer.contentType).toBe("application/sdp");
                              });

                              it("offer has one m=audio and zero m=video", () => {
                                if (!offer) {
                                  expect.fail("Offer undefined");
                                }
                                expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                                expect(offer.body).toStrictEqual(exactlyZeroField("m=video"));
                              });

                              it("offer has one a=recvonly", () => {
                                if (!offer) {
                                  expect.fail("Offer undefined");
                                }
                                expect(offer.body).toStrictEqual(exactlyOneField("a=recvonly"));
                              });

                              it("offer has at least one a=candidate", () => {
                                if (!offer) {
                                  expect.fail("Offer undefined");
                                }
                                expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
                              });

                              it("transceiver direction should be recvonly", () => {
                                const transceivers = sdh2.peerConnection?.getTransceivers();
                                if (!transceivers) {
                                  expect.fail("Transceivers undefined");
                                }
                                expect(transceivers.length).toBe(1);
                                expect(transceivers[0].direction).toBe("recvonly");
                              });

                              it("local media stream state", () => {
                                expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                                expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                              });

                              it("remote media stream state", () => {
                                expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                                expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                              });

                              describe("sdh1 setDescription", () => {
                                beforeEach(async () => {
                                  resetSpies();
                                  if (!offer) {
                                    throw new Error("Offer undefined.");
                                  }
                                  return sdh1.setDescription(offer.body);
                                });

                                it("signaling state have-remote-offer", () => {
                                  expect(sdh1.peerConnection?.signalingState).toBe("have-remote-offer");
                                });

                                it("local media stream state", () => {
                                  expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                                  expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                                });

                                it("remote media stream state", () => {
                                  expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                                  expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                                });

                                describe("sdh1 getDescription", () => {
                                  beforeEach(async () => {
                                    resetSpies();
                                    answer = undefined;
                                    return sdh1.getDescription().then((description) => {
                                      answer = description;
                                    });
                                  });

                                  it("answer was created", () => {
                                    if (!answer) {
                                      expect.fail("Answer undefined");
                                    }
                                    expect(answer.body).not.toBe("");
                                    expect(answer.contentType).toBe("application/sdp");
                                  });

                                  it("answer has one a=sendonly", () => {
                                    if (!answer) {
                                      expect.fail("Answer undefined");
                                    }
                                    expect(answer.body).toStrictEqual(exactlyOneField("a=sendonly"));
                                  });

                                  it("hasDescription should be true", () => {
                                    expect(answer).not.toBe(undefined);
                                    if (answer) {
                                      expect(sdh1.hasDescription(answer.contentType)).toBe(true);
                                    }
                                  });

                                  it("signaling state should be stable", () => {
                                    expect(sdh1.peerConnection?.signalingState).toBe("stable");
                                  });

                                  it("transceiver direction should be sendonly", () => {
                                    const transceivers = sdh1.peerConnection?.getTransceivers();
                                    if (!transceivers) {
                                      expect.fail("Transceivers undefined");
                                    }
                                    expect(transceivers.length).toBe(1);
                                    expect(transceivers[0].direction).toBe("sendonly");
                                  });

                                  it("local media stream state", () => {
                                    expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                                    expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                                  });

                                  it("remote media stream state", () => {
                                    expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                                    expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                                  });

                                  describe("sdh2 setDescription", () => {
                                    beforeEach(async () => {
                                      resetSpies();
                                      if (!answer) {
                                        throw new Error("Answer undefined.");
                                      }
                                      return sdh2.setDescription(answer.body);
                                    });

                                    it("signaling state should be stable", () => {
                                      expect(sdh2.peerConnection?.signalingState).toBe("stable");
                                    });

                                    it("transceiver direction should be recvonly", () => {
                                      const transceivers = sdh2.peerConnection?.getTransceivers();
                                      if (!transceivers) {
                                        expect.fail("Transceivers undefined");
                                      }
                                      expect(transceivers.length).toBe(1);
                                      expect(transceivers[0].direction).toBe("recvonly");
                                    });

                                    it("local media stream state", () => {
                                      expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                                      expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                                    });

                                    it("remote media stream state", () => {
                                      expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                                      expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                                    });
                                  });
                                });
                              });
                            });
                          });
                        });
                      });
                    });
                  });
                });
              });
            });

            describe("sdh1 getDescription - video (upgrade)", () => {
              beforeEach(async () => {
                resetSpies();
                offer = undefined;
                return sdh1
                  .getDescription({
                    constraints: {
                      video: true
                    }
                  })
                  .then((description) => {
                    offer = description;
                  });
              });

              it("offer was created", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).not.toBe("");
                expect(offer.contentType).toBe("application/sdp");
              });

              it("offer has one m=audio and one m=video", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                expect(offer.body).toStrictEqual(exactlyOneField("m=video"));
              });

              it("offer has two a=sendrecv", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(exactlyTwoField("a=sendrecv"));
              });

              it("offer has at least one a=candidate", () => {
                if (!offer) {
                  expect.fail("Offer undefined");
                }
                expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
              });

              it("transceiver direction should be sendrecv", () => {
                const transceivers = sdh1.peerConnection?.getTransceivers();
                if (!transceivers) {
                  expect.fail("Transceivers undefined");
                }
                expect(transceivers.length).toBe(2);
                expect(transceivers[0].direction).toBe("sendrecv");
                expect(transceivers[1].direction).toBe("sendrecv");
              });

              it("local media stream state", () => {
                expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(2);
                expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(1);
              });

              it("remote media stream state", () => {
                expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
              });

              describe("sdh2 setDescription", () => {
                beforeEach(async () => {
                  resetSpies();
                  if (!offer) {
                    throw new Error("Offer undefined.");
                  }
                  return sdh2.setDescription(offer.body);
                });

                it("signaling state have-remote-offer", () => {
                  expect(sdh2.peerConnection?.signalingState).toBe("have-remote-offer");
                });

                it("local media stream state", () => {
                  expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                  expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                });

                it("remote media stream state", () => {
                  expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(1);
                  expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                });

                describe("sdh2 getDescription - video", () => {
                  beforeEach(async () => {
                    resetSpies();
                    answer = undefined;
                    return sdh2
                      .getDescription({
                        constraints: {
                          video: true
                        }
                      })
                      .then((description) => {
                        answer = description;
                      });
                  });

                  it("answer was created", () => {
                    if (!answer) {
                      expect.fail("Answer undefined");
                    }
                    expect(answer.body).not.toBe("");
                    expect(answer.contentType).toBe("application/sdp");
                  });

                  it("answer has one m=audio and one m=video", () => {
                    if (!answer) {
                      expect.fail("Answer undefined");
                    }
                    expect(answer.body).toStrictEqual(exactlyOneField("m=audio"));
                    expect(answer.body).toStrictEqual(exactlyOneField("m=video"));
                  });

                  it("answer has two a=sendrecv", () => {
                    if (!answer) {
                      expect.fail("Answer undefined");
                    }
                    expect(answer.body).toStrictEqual(exactlyTwoField("a=sendrecv"));
                  });

                  it("answer has at least one a=candidate", () => {
                    if (!answer) {
                      expect.fail("Answer undefined");
                    }
                    expect(answer.body).toStrictEqual(atLeastOneField("a=candidate"));
                  });

                  it("hasDescription should be true", () => {
                    expect(answer).not.toBe(undefined);
                    if (answer) {
                      expect(sdh2.hasDescription(answer.contentType)).toBe(true);
                    }
                  });

                  it("signaling state should be stable", () => {
                    expect(sdh2.peerConnection?.signalingState).toBe("stable");
                  });

                  it("transceiver direction should be sendrecv", () => {
                    const transceivers = sdh2.peerConnection?.getTransceivers();
                    if (!transceivers) {
                      expect.fail("Transceivers undefined");
                    }
                    expect(transceivers.length).toBe(2);
                    expect(transceivers[0].direction).toBe("sendrecv");
                    expect(transceivers[1].direction).toBe("sendrecv");
                  });

                  it("local media stream state", () => {
                    expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(2);
                    expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(1);
                  });

                  it("remote media stream state", () => {
                    expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                    expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                  });

                  describe("sdh1 setDescription", () => {
                    beforeEach(async () => {
                      resetSpies();
                      if (!answer) {
                        throw new Error("Answer undefined.");
                      }
                      return sdh1.setDescription(answer.body);
                    });

                    it("signaling state should be stable", () => {
                      expect(sdh1.peerConnection?.signalingState).toBe("stable");
                    });

                    it("transceiver direction should be sendrecv", () => {
                      const transceivers = sdh1.peerConnection?.getTransceivers();
                      if (!transceivers) {
                        expect.fail("Transceivers undefined");
                      }
                      expect(transceivers.length).toBe(2);
                      expect(transceivers[0].direction).toBe("sendrecv");
                      expect(transceivers[1].direction).toBe("sendrecv");
                    });

                    it("local media stream state", () => {
                      expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                      expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                    });

                    it("remote media stream state", () => {
                      expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(1);
                      expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                    });

                    describe("sdh1 getDescription - video with ice restart", () => {
                      beforeEach(async () => {
                        resetSpies();
                        offer = undefined;
                        return sdh1
                          .getDescription({
                            constraints: {
                              video: true
                            },
                            offerOptions: {
                              iceRestart: true
                            }
                          })
                          .then((description) => {
                            offer = description;
                          });
                      });

                      it("offer was created", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).not.toBe("");
                        expect(offer.contentType).toBe("application/sdp");
                      });

                      it("offer has one m=audio and one m=video", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                        expect(offer.body).toStrictEqual(exactlyOneField("m=video"));
                      });

                      it("offer has at least one a=candidate", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
                      });

                      it("local media stream state", () => {
                        expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                        expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                      });

                      it("remote media stream state", () => {
                        expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                        expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                      });
                    });

                    describe("sdh1 getDescription - video with constraints change", () => {
                      beforeEach(async () => {
                        resetSpies();
                        offer = undefined;
                        return sdh1
                          .getDescription({
                            constraints: {
                              video: {
                                aspectRatio: 1.77
                              }
                            }
                          })
                          .then((description) => {
                            offer = description;
                          });
                      });

                      it("offer was created", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).not.toBe("");
                        expect(offer.contentType).toBe("application/sdp");
                      });

                      it("offer has one m=audio and one m=video", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                        expect(offer.body).toStrictEqual(exactlyOneField("m=video"));
                      });

                      it("offer has at least one a=candidate", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
                      });

                      it("local media stream state", () => {
                        expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(2);
                        expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(2);
                      });

                      it("remote media stream state", () => {
                        expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                        expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                      });
                    });

                    describe("sdh1 getDescription - video (no change)", () => {
                      beforeEach(async () => {
                        resetSpies();
                        offer = undefined;
                        return sdh1
                          .getDescription({
                            constraints: {
                              audio: true,
                              video: true
                            }
                          })
                          .then((description) => {
                            offer = description;
                          });
                      });

                      it("offer was created", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).not.toBe("");
                        expect(offer.contentType).toBe("application/sdp");
                      });

                      it("offer has one m=audio and one m=video", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(exactlyOneField("m=audio"));
                        expect(offer.body).toStrictEqual(exactlyOneField("m=video"));
                      });

                      it("offer has at least one a=candidate", () => {
                        if (!offer) {
                          expect.fail("Offer undefined");
                        }
                        expect(offer.body).toStrictEqual(atLeastOneField("a=candidate"));
                      });

                      it("local media stream state", () => {
                        expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                        expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                      });

                      it("remote media stream state", () => {
                        expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                        expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                      });

                      describe("sdh2 setDescription", () => {
                        beforeEach(async () => {
                          resetSpies();
                          if (!offer) {
                            throw new Error("Offer undefined.");
                          }
                          return sdh2.setDescription(offer.body);
                        });

                        it("signaling state have-remote-offer", () => {
                          expect(sdh2.peerConnection?.signalingState).toBe("have-remote-offer");
                        });

                        it("local media stream state", () => {
                          expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                          expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                        });

                        it("remote media stream state", () => {
                          expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                          expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                        });

                        describe("sdh2 getDescription", () => {
                          beforeEach(async () => {
                            resetSpies();
                            answer = undefined;
                            return sdh2.getDescription().then((description) => {
                              answer = description;
                            });
                          });

                          it("answer was created", () => {
                            if (!answer) {
                              expect.fail("Answer undefined");
                            }
                            expect(answer.body).not.toBe("");
                            expect(answer.contentType).toBe("application/sdp");
                          });

                          it("answer has one m=audio and one m=video", () => {
                            if (!answer) {
                              expect.fail("Answer undefined");
                            }
                            expect(answer.body).toStrictEqual(exactlyOneField("m=audio"));
                            expect(answer.body).toStrictEqual(exactlyOneField("m=video"));
                          });

                          it("answer has at least one a=candidate", () => {
                            if (!answer) {
                              expect.fail("Answer undefined");
                            }
                            expect(answer.body).toStrictEqual(atLeastOneField("a=candidate"));
                          });

                          it("hasDescription should be true", () => {
                            expect(answer).not.toBe(undefined);
                            if (answer) {
                              expect(sdh2.hasDescription(answer.contentType)).toBe(true);
                            }
                          });

                          it("signaling state should be stable", () => {
                            expect(sdh2.peerConnection?.signalingState).toBe("stable");
                          });

                          it("local media stream state", () => {
                            expect(sdh2LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                            expect(sdh2LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                          });

                          it("remote media stream state", () => {
                            expect(sdh2RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                            expect(sdh2RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                          });

                          describe("sdh1 setDescription", () => {
                            beforeEach(async () => {
                              resetSpies();
                              if (!answer) {
                                throw new Error("Answer undefined.");
                              }
                              return sdh1.setDescription(answer.body);
                            });

                            it("signaling state should be stable", () => {
                              expect(sdh1.peerConnection?.signalingState).toBe("stable");
                            });

                            it("local media stream state", () => {
                              expect(sdh1LocalOnAddTrackSpy).toHaveBeenCalledTimes(0);
                              expect(sdh1LocalOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                            });

                            it("remote media stream state", () => {
                              expect(sdh1RemoteOnAddTrackSpy).toHaveBeenCalledTimes(0);
                              expect(sdh1RemoteOnRemoveTrackSpy).toHaveBeenCalledTimes(0);
                            });
                          });
                        });
                      });
                    });
                  });
                });
              });
            });

            describe("sdh1 sendDtmf", () => {
              let result = false;

              beforeEach(() => {
                result = sdh1.sendDtmf("1");
              });

              it("dtmf should send", () => {
                expect(result).toBe(true);
              });

              it("signaling state should be stable", () => {
                expect(sdh1.peerConnection?.signalingState).toBe("stable");
              });
            });
          });
        });
      });
    });
  });
});
