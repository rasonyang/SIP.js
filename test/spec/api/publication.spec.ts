import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Publisher } from "../../../lib/api/index.js";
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

  // A refresh has no content, but the PUBLISH which recovers from its failure needs the last one.
  describe.each([
    { failure: "SIP/2.0 412 Conditional Request Failed", expires: "Expires: 3600" },
    { failure: "SIP/2.0 423 Interval Too Brief\r\nMin-Expires: 9000", expires: "Expires: 9000" }
  ])("Alice publishes twice, and the refresh gets a $failure", ({ failure, expires }) => {
    let publisher: Publisher;

    /** Answers the last PUBLISH, as no user agent accepts one. */
    async function respond(statusLine: string, ...headers: Array<string>): Promise<void> {
      const copied = lastPublish()
        .split("\r\n")
        .filter((line) => /^(Via|From|To|Call-ID|CSeq):/.test(line));
      alice.transport.receive([statusLine, ...copied, ...headers, "Content-Length: 0", "", ""].join("\r\n"));
      await soon();
    }

    function lastPublish(): string {
      return alice.transportSendSpy.mock.lastCall?.[0];
    }

    beforeEach(async () => {
      alice.transportSendSpy.mockImplementation(() => Promise.resolve()); // so that Bob does not answer
      publisher = new Publisher(alice.userAgent, bob.uri, "presence", { unpublishOnClose: false });
      await publisher.publish("one");
      await respond("SIP/2.0 200 OK", "SIP-ETag: first", "Expires: 3600");
      await publisher.publish("two", { contentType: "application/pidf+xml" });
      await respond("SIP/2.0 200 OK", "SIP-ETag: second", "Expires: 3600");
      await soon(3600 * 900);
    });

    afterEach(() => publisher.dispose());

    it("her ua should send a refresh without content", () => {
      expect(alice.transportSendSpy).toHaveBeenCalledTimes(3);
      expect(lastPublish()).toContain("\r\nSIP-If-Match: second\r\n");
      expect(lastPublish()).not.toContain("Content-Type");
      expect(lastPublish()).toMatch(/\r\n\r\n$/);
    });

    it("her ua should send the last content again, with its type", async () => {
      await respond(failure);
      expect(alice.transportSendSpy).toHaveBeenCalledTimes(4);
      expect(lastPublish()).toContain(`\r\n${expires}\r\n`);
      expect(lastPublish()).toContain("\r\nContent-Type: application/pidf+xml\r\n");
      expect(lastPublish()).toMatch(/\r\n\r\ntwo$/);
    });
  });

  it("Alice publishes without a content type, and it is sent as text/plain", async () => {
    const publisher = new Publisher(alice.userAgent, bob.uri, "presence", { unpublishOnClose: false });
    await publisher.publish("one");
    expect(alice.transportSendSpy.mock.lastCall?.[0]).toContain("\r\nContent-Type: text/plain\r\n");
    await publisher.dispose();
  });

  it("Alice publishes with a content type, and it is not kept for what she publishes next", async () => {
    alice.transportSendSpy.mockImplementation(() => Promise.resolve()); // so that Bob does not refuse
    const publisher = new Publisher(alice.userAgent, bob.uri, "presence", { unpublishOnClose: false });
    await publisher.publish("one", { contentType: "application/pidf+xml" });
    expect(alice.transportSendSpy.mock.lastCall?.[0]).toContain("\r\nContent-Type: application/pidf+xml\r\n");
    await publisher.publish("two");
    expect(alice.transportSendSpy.mock.lastCall?.[0]).toContain("\r\nContent-Type: text/plain\r\n");
    await publisher.dispose();
  });
});
