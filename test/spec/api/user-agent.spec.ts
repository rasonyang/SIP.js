import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Inviter, Messager, SessionState } from "../../../lib/api/index.js";
import { connectUserFake, makeUserFake, UserFake } from "../../support/user-fake.js";
import { soon } from "../../support/core/utils.js";

/**
 * TODO:
 * UserAgent Integration Tests
 */

describe("API UserAgent", () => {
  let alice: UserFake;
  let bob: UserFake;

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

  describe("Alice exists", () => {
    beforeEach(async () => {
      await soon();
    });

    it("has a configuration", () => {
      const configuration = alice.userAgent.configuration;
      expect(configuration).toBeDefined();
    });
  });

  describe("Alice has extra option tags, one of them not registered", () => {
    const supported = /^Supported: (.*)$/m;
    const given = "outbound, 100rel, replaces, timer, x-own";

    beforeEach(async () => {
      await alice.userAgent.stop();
      alice = await makeUserFake("alice", "example.com", "Alice", {
        sipExtensionExtraSupported: ["timer", "x-own", "replaces"]
      });
      connectUserFake(alice, bob);
    });

    it("her ua should send them as given in a request, and each once", async () => {
      new Messager(alice.userAgent, bob.uri, "text").message();
      await bob.transport.waitReceived();
      const message = alice.transportSendSpy.mock.calls[0][0];
      expect(message).toMatch(/^MESSAGE /);
      expect(supported.exec(message)?.[1]).toBe(given);
    });

    it("her ua should send them as given in a response", async () => {
      alice.userAgent.delegate = { onInvite: (invitation): Promise<void> => invitation.reject() };
      const inviter = new Inviter(bob.userAgent, alice.uri);
      inviter.invite();
      await soon();
      await expect.poll(() => inviter.state).toBe(SessionState.Terminated);
      const response = alice.transportSendSpy.mock.calls
        .map(([sent]) => sent)
        .find((sent) => /^SIP\/2\.0 480/.test(sent));
      expect(supported.exec(response)?.[1]).toBe(given);
    });
  });
});
