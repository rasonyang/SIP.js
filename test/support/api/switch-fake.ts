import { TransportFake } from "./transport-fake.js";
import { UserFake } from "../user-fake.js";

/** What identifies a call. The switch has the same place in it whether it called the phone or was called. */
export interface SwitchCall {
  callId: string;
  switchTag: string;
  phoneTag: string;
}

/** The parts of a request which a test can set to something a well-behaved peer would not send. */
export interface SwitchRequestOptions {
  headers?: Array<string>;
  body?: string;
  callId?: string;
  fromTag?: string;
  toTag?: string;
}

// The specs may replace the timers.
const realSetTimeout = setTimeout;

/** Lets everything happen which does not wait for a timer of the library. */
export function settle(ms = 50): Promise<void> {
  return new Promise((resolve) => realSetTimeout(resolve, ms));
}

/** The value of the first header with the name. */
export function header(message: string, name: string): string {
  const match = new RegExp(`^${name}: *(.*)$`, "im").exec(message.split("\r\n\r\n")[0]);
  return match ? match[1].trim() : "";
}

function tag(value: string): string {
  const match = /;tag=([^;]+)/.exec(value);
  return match ? match[1] : "";
}

export function statusCode(message: string): number {
  const match = /^SIP\/2\.0 (\d{3})/.exec(message);
  return match ? Number(match[1]) : 0;
}

export function body(message: string): string {
  return message.split("\r\n\r\n").slice(1).join("\r\n\r\n");
}

/**
 * The peer of a phone, written out as SIP messages: what is given to the transport of the phone is text, and so is what
 * the phone sent. Nothing of the library is used on this side.
 *
 * By itself it only does what every peer has to do: it acknowledges a 2xx response to its INVITE, and accepts a BYE.
 */
export class SwitchFake {
  private static count = 0;

  /** All messages which the phone has sent. */
  public readonly received: Array<string> = [];

  private cseq = 0;
  private uri = "sip:1000@switch.example.com";

  constructor(private phone: Pick<UserFake, "transport" | "uri" | "userAgent">) {
    const transport = new TransportFake(phone.userAgent.getLogger("SwitchFake"));
    transport.onMessage = (message): void => this.receive(message);
    phone.transport.addPeer(transport);
  }

  /** The requests with the method which the phone has sent. */
  public requests(method: string): Array<string> {
    return this.received.filter((message) => message.startsWith(`${method} `));
  }

  /** The status codes of all responses to the request, in the order they were sent. */
  public statusCodes(request: string): Array<number> {
    return this.responses(request).map(statusCode);
  }

  /** Resolves with the final response to the request. */
  public finalResponse(request: string): Promise<string> {
    return this.until(
      () => this.responses(request).find((response) => statusCode(response) >= 200),
      `a final response to ${request.split("\r\n")[0]}`
    );
  }

  /** Resolves with the request number `index` with the method which the phone has sent. */
  public nextRequest(method: string, index: number): Promise<string> {
    return this.until(() => this.requests(method)[index], `${method} number ${index}`);
  }

  /** Calls the phone. The tag of the phone is known when it is ringing. */
  public invite(options: SwitchRequestOptions = {}): string {
    const id = ++SwitchFake.count;
    const call = { callId: options.callId || `call-${id}`, switchTag: options.fromTag || `switch-${id}`, phoneTag: "" };
    return this.request(call, "INVITE", {
      ...options,
      headers: ["Content-Type: application/sdp", ...(options.headers || [])]
    });
  }

  /** Resolves with the call as soon as the phone has sent a provisional response with its tag. */
  public async ringing(invite: string): Promise<SwitchCall> {
    const response = await this.until(
      () => this.responses(invite).find((message) => statusCode(message) > 100),
      "a provisional response"
    );
    return this.call(invite, response);
  }

  /** The call which the INVITE of the switch and a response of the phone belong to. */
  public call(invite: string, response: string): SwitchCall {
    return {
      callId: header(invite, "Call-ID"),
      switchTag: tag(header(invite, "From")),
      phoneTag: tag(header(response, "To"))
    };
  }

  /** Sends a request in the call and returns it. */
  public request(call: SwitchCall, method: string, options: SwitchRequestOptions = {}): string {
    const toTag = options.toTag === undefined ? call.phoneTag : options.toTag;
    return this.deliver(
      `${method} ${this.phone.uri} SIP/2.0`,
      [
        `Via: SIP/2.0/WSS switch.example.com;branch=z9hG4bK-${++this.cseq}-${call.callId}`,
        "Max-Forwards: 70",
        `From: <${this.uri}>;tag=${options.fromTag || call.switchTag}`,
        `To: <${this.phone.uri}>${toTag ? `;tag=${toTag}` : ""}`,
        `Call-ID: ${options.callId || call.callId}`,
        `CSeq: ${this.cseq} ${method}`,
        `Contact: <${this.uri}>`,
        ...(options.headers || [])
      ],
      options.body
    );
  }

  public notify(call: SwitchCall, event: string | undefined, options: SwitchRequestOptions = {}): string {
    const headers = event === undefined ? [] : [`Event: ${event}`];
    return this.request(call, "NOTIFY", {
      ...options,
      headers: [...headers, "Subscription-State: active", ...(options.headers || [])]
    });
  }

  /** Cancels an INVITE of the switch. */
  public cancel(invite: string): string {
    return this.deliver(`CANCEL ${this.phone.uri} SIP/2.0`, [
      ...["Via", "Max-Forwards", "From", "To", "Call-ID"].map((name) => `${name}: ${header(invite, name)}`),
      `CSeq: ${parseInt(header(invite, "CSeq"), 10)} CANCEL`
    ]);
  }

  /** Acknowledges the final response to an INVITE of the switch, if it is not a 2xx. */
  public async acknowledge(invite: string): Promise<string> {
    const response = await this.finalResponse(invite);
    return this.deliver(`ACK ${this.phone.uri} SIP/2.0`, [
      ...["Via", "Max-Forwards", "From", "Call-ID"].map((name) => `${name}: ${header(invite, name)}`),
      `To: ${header(response, "To")}`,
      `CSeq: ${parseInt(header(invite, "CSeq"), 10)} ACK`
    ]);
  }

  /** Responds to a request of the phone and returns the response. */
  public respond(request: string, status: string, sdp = "", toTag = "", headers: Array<string> = []): string {
    const to = header(request, "To");
    return this.deliver(
      `SIP/2.0 ${status}`,
      [
        ...["Via", "From", "Call-ID", "CSeq"].map((name) => `${name}: ${header(request, name)}`),
        `To: ${to}${tag(to) || !toTag ? "" : `;tag=${toTag}`}`,
        `Contact: <${this.uri}>`,
        ...(sdp ? ["Content-Type: application/sdp"] : []),
        ...headers
      ],
      sdp
    );
  }

  private receive(message: string): void {
    this.received.push(message);
    if (message.startsWith("BYE ")) {
      this.respond(message, "200 OK");
    }
    if (/^2/.test(String(statusCode(message))) && / INVITE$/.test(header(message, "CSeq"))) {
      this.deliver(`ACK ${this.phone.uri} SIP/2.0`, [
        `Via: SIP/2.0/WSS switch.example.com;branch=z9hG4bK-ack-${++this.cseq}`,
        "Max-Forwards: 70",
        ...["From", "To", "Call-ID"].map((name) => `${name}: ${header(message, name)}`),
        `CSeq: ${parseInt(header(message, "CSeq"), 10)} ACK`
      ]);
    }
  }

  private responses(request: string): Array<string> {
    return this.received.filter(
      (message) =>
        statusCode(message) > 0 &&
        header(message, "Call-ID") === header(request, "Call-ID") &&
        header(message, "CSeq") === header(request, "CSeq")
    );
  }

  private deliver(startLine: string, headers: Array<string>, content = ""): string {
    const length = new TextEncoder().encode(content).length;
    const message = [startLine, ...headers, `Content-Length: ${length}`, "", content].join("\r\n");
    this.phone.transport.receive(message);
    return message;
  }

  private async until<T>(find: () => T | undefined, what: string): Promise<T> {
    for (let i = 0; i < 400; i++) {
      const found = find();
      if (found !== undefined) {
        return found;
      }
      await settle(10);
    }
    throw new Error(`The phone did not send ${what}. It sent:\n${this.received.join("\n---\n")}`);
  }
}
