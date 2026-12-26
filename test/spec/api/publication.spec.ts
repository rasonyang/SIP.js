import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectUserFake, makeUserFake, UserFake } from "../../support/user-fake.js";
import { soon } from "../../support/core/utils.js";

/**
 * TODO:
 * Publication Integration Tests
 */

describe("API Publication", () => {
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
});
