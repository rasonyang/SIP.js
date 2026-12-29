import { Server, WebSocket } from "mock-socket";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { TransportState } from "../../../../lib/api/index.js";
import { LoggerFactory } from "../../../../lib/core/index.js";
import { Transport } from "../../../../lib/platform/web/index.js";

/** A keep-alive is sent every 8 to 10 s, and its answer is awaited for 2 s. */
describe("Web Transport keep-alive", () => {
  const url = "wss://localhost:8080";
  const ping = "\r\n\r\n";
  const pong = "\r\n";
  let server: Server;
  let sockets: Array<WebSocket>;
  let pings: Array<number>;
  /** What the server does with a keep-alive. */
  let onPing: (socket: WebSocket) => void;
  let transport: Transport;
  let onDisconnect: Mock;
  let onMessage: Mock;

  const answer = (socket: WebSocket): void => socket.send(pong);
  const silent = (): void => undefined;
  const pass = (seconds: number): Promise<unknown> => vi.advanceTimersByTimeAsync(seconds * 1000);

  async function connect(options: { keepAliveInterval?: number } = { keepAliveInterval: 10 }): Promise<void> {
    transport = new Transport(new LoggerFactory().getLogger("sip.Transport"), {
      server: url,
      keepAliveDebounce: 2,
      ...options
    });
    transport.onDisconnect = onDisconnect;
    transport.onMessage = onMessage;
    await reconnect();
  }
  async function reconnect(): Promise<void> {
    const connected = transport.connect();
    await pass(0.01);
    await connected;
  }
  /** Lets time pass until the server has got a number of keep-alives. */
  async function untilPings(count: number): Promise<void> {
    for (let i = 0; pings.length < count; i++) {
      expect(i).toBeLessThan(1000);
      await pass(0.1);
    }
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    sockets = [];
    pings = [];
    onPing = answer;
    onDisconnect = vi.fn();
    onMessage = vi.fn();
    server = new Server(url, { selectProtocol: () => "sip" });
    server.on("connection", (client) => {
      const socket = client as unknown as WebSocket;
      sockets.push(socket);
      client.on("message", (data) => {
        if (data === ping) {
          pings.push(Date.now());
          onPing(socket);
        }
      });
    });
  });
  afterEach(() => {
    void transport.dispose();
    server.stop();
    vi.useRealTimers();
  });

  it("a server which answered and then stops: Disconnected in time, with one error", async () => {
    await connect();
    await untilPings(2);
    await pass(1);
    onPing = silent;
    await untilPings(3);
    await pass(1.8);
    expect(transport.state).toBe(TransportState.Connected);
    await pass(0.3);
    expect(transport.state).toBe(TransportState.Disconnected);
    await pass(60);
    expect(onDisconnect.mock.calls).toStrictEqual([[expect.any(Error)]]);
    expect(pings.length).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes the WebSocket which is lost", async () => {
    await connect();
    await untilPings(1);
    await pass(1);
    const close = vi.spyOn(transport.ws as globalThis.WebSocket, "close");
    onPing = silent;
    await untilPings(2);
    await pass(2.5);
    expect(close).toHaveBeenCalledTimes(1);
  });

  for (const when of ["before", "after"]) {
    it(`${when === "before" ? "control: " : ""}a close event ${when} the next connect() does no harm`, async () => {
      await connect();
      await untilPings(1);
      await pass(1);
      const old = transport.ws as globalThis.WebSocket;
      vi.spyOn(old, "close").mockImplementation(() => undefined); // dead: no close event of its own
      onPing = silent;
      await untilPings(2);
      await pass(2.5);
      const closed = (): boolean => old.dispatchEvent(Object.assign(new Event("close"), { code: 1006 }));
      if (when === "before") {
        closed();
      }
      onPing = answer;
      await reconnect();
      if (when === "after") {
        closed();
      }
      await pass(60);
      expect(transport.state).toBe(TransportState.Connected);
      expect(onDisconnect).toHaveBeenCalledTimes(1);
      expect(pings.length).toBeGreaterThan(5);
    });
  }

  it("control: a server which never answers stays connected", async () => {
    onPing = silent;
    await connect();
    await pass(100);
    expect(pings.length).toBeGreaterThan(8);
    expect(transport.state).toBe(TransportState.Connected);
  });

  it("control: an answer counts for its own connection only", async () => {
    await connect();
    await untilPings(2);
    await pass(1);
    const disconnected = transport.disconnect();
    await pass(0.01);
    await disconnected;
    onPing = silent;
    await reconnect();
    await pass(100);
    expect(transport.state).toBe(TransportState.Connected);
  });

  it("control: an answer which arrives while disconnecting does not count for the next connection", async () => {
    onPing = silent;
    await connect();
    const old = transport.ws as globalThis.WebSocket;
    const disconnected = transport.disconnect();
    old.dispatchEvent(Object.assign(new Event("message"), { data: pong }));
    await pass(0.01);
    await disconnected;
    await reconnect();
    await pass(100);
    expect(pings.length).toBeGreaterThan(8);
    expect(transport.state).toBe(TransportState.Connected);
  });

  it("control: a server which sends keep-alives of its own, but does not answer ours, stays connected", async () => {
    onPing = (socket) => pings.length < 3 && socket.send(ping);
    await connect();
    await pass(100);
    expect(transport.state).toBe(TransportState.Connected);
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("control: a server which always answers stays connected, and disconnect() leaves no timer", async () => {
    await connect();
    await pass(100);
    expect(transport.state).toBe(TransportState.Connected);
    onPing = silent;
    await untilPings(pings.length + 1);
    const disconnected = transport.disconnect();
    await pass(0.01);
    await disconnected;
    expect(vi.getTimerCount()).toBe(0);
    await pass(60);
    expect(onDisconnect.mock.calls).toStrictEqual([[]]);
  });

  it("control: a SIP message in place of the answer shows that the connection is alive", async () => {
    await connect();
    await untilPings(2);
    await pass(1);
    onPing = (socket) => socket.send("OPTIONS sip:me@example.com SIP/2.0\r\n\r\n");
    await pass(100);
    expect(transport.state).toBe(TransportState.Connected);
    expect(onMessage.mock.calls.length).toBeGreaterThan(8);
  });

  it("control: by default nothing is sent", async () => {
    await connect({});
    await pass(100);
    expect(pings.length).toBe(0);
  });
});
