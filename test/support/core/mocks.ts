import { vi, type Mocked } from "vitest";
import { SIPExtension, UserAgent, UserAgentRegisteredOptionTags } from "../../../lib/api/index.js";
import {
  DigestAuthentication,
  IncomingAckRequest,
  IncomingInviteRequest,
  IncomingRequestMessage,
  IncomingResponseMessage,
  LoggerFactory,
  OutgoingRequestDelegate,
  OutgoingSubscribeRequestDelegate,
  Parser,
  SessionDelegate,
  SubscriptionDelegate,
  Transport,
  UserAgentCoreConfiguration,
  UserAgentCoreDelegate
} from "../../../lib/core/index.js";
import { URI } from "../../../lib/grammar/index.js";
import { createRandomToken } from "../../../lib/core/messages/utils.js";

export function connectTransportToUA(transport: Mocked<Transport>, ua: UserAgent): void {
  transport.send.mockImplementation((message: string) => {
    // console.log(`Sending to ${ua.configuration.displayName}...`);
    // console.log(message);
    const incomingMessage = Parser.parseMessage(message, ua.getLogger("sip.parser"));
    Promise.resolve().then(() => {
      if (incomingMessage instanceof IncomingRequestMessage) {
        ua.userAgentCore.receiveIncomingRequestFromTransport(incomingMessage);
      }
      if (incomingMessage instanceof IncomingResponseMessage) {
        ua.userAgentCore.receiveIncomingResponseFromTransport(incomingMessage);
      }
    });
    return Promise.resolve();
  });
}

export function connectTransportToUAFork(transport: Mocked<Transport>, ua1: UserAgent, ua2: UserAgent): void {
  transport.send.mockImplementation((message: string) => {
    // console.log(`Sending to ${ua1.configuration.displayName} and ${ua2.configuration.displayName}...`);
    // console.log(message);
    // Fork into two copies of the message.
    const incomingMessage1 = Parser.parseMessage(message, ua1.getLogger("sip.parser"));
    const incomingMessage2 = Parser.parseMessage(message, ua2.getLogger("sip.parser"));

    const requestMatches = (incomingMessage: IncomingRequestMessage, ua: UserAgent): boolean => {
      // FIXME: Configuration URI is a bad mix of tyes currently. It also needs to exist.
      if (!(ua.configuration.uri instanceof URI)) {
        throw new Error("Configuration URI not instance of URI.");
      }
      if (!incomingMessage.ruri) {
        // FIXME: A request message should always have an ruri
        throw new Error("Request-URI undefined.");
      }
      const ruri = incomingMessage.ruri;
      const ruriMatches = (uri: URI | undefined): boolean => {
        return !!uri && uri.user === ruri.user;
      };
      if (
        !ruriMatches(ua.configuration.uri) &&
        !(ruriMatches(ua.contact.uri) || ruriMatches(ua.contact.pubGruu) || ruriMatches(ua.contact.tempGruu))
      ) {
        return false;
      }
      return true;
    };

    Promise.resolve().then(() => {
      if (!ua1.userAgentCore) {
        throw new Error("User agent core undefined.");
      }
      if (incomingMessage1 instanceof IncomingRequestMessage) {
        if (requestMatches(incomingMessage1, ua1)) {
          ua1.userAgentCore.receiveIncomingRequestFromTransport(incomingMessage1);
        }
      }
      // TODO: Responses are not routed to specific UA...
      if (incomingMessage1 instanceof IncomingResponseMessage) {
        ua1.userAgentCore.receiveIncomingResponseFromTransport(incomingMessage1);
      }
    });
    Promise.resolve().then(() => {
      if (!ua2.userAgentCore) {
        throw new Error("User agent core undefined.");
      }
      if (incomingMessage2 instanceof IncomingRequestMessage) {
        if (requestMatches(incomingMessage2, ua2)) {
          ua2.userAgentCore.receiveIncomingRequestFromTransport(incomingMessage2);
        }
      }
      // TODO: Responses are not routed to specific UA...
      if (incomingMessage2 instanceof IncomingResponseMessage) {
        ua2.userAgentCore.receiveIncomingResponseFromTransport(incomingMessage2);
      }
    });
    return Promise.resolve();
  });
}

/** Mocked user agent core delegate factory function. */
export function makeMockOutgoingRequestDelegate(): Mocked<Required<OutgoingRequestDelegate>> {
  const delegate = {
    onAccept: vi.fn(),
    onProgress: vi.fn(),
    onRedirect: vi.fn(),
    onReject: vi.fn(),
    onTrying: vi.fn()
  } as unknown as Mocked<Required<OutgoingRequestDelegate>>;
  return delegate;
}

/** Mocked user agent core delegate factory function. */
export function makeMockOutgoingSubscribeRequestDelegate(): Mocked<Required<OutgoingSubscribeRequestDelegate>> {
  const delegate = {
    onAccept: vi.fn(),
    onProgress: vi.fn(),
    onRedirect: vi.fn(),
    onReject: vi.fn(),
    onTrying: vi.fn(),
    onNotify: vi.fn(),
    onNotifyTimeout: vi.fn()
  } as unknown as Mocked<Required<OutgoingSubscribeRequestDelegate>>;
  return delegate;
}

/** Mocked session delegate factory function. */
export function makeMockSessionDelegate(): Mocked<Required<SessionDelegate>> {
  const delegate = {
    onAck: vi.fn(),
    onAckTimeout: vi.fn(),
    onBye: vi.fn(),
    onInfo: vi.fn(),
    onInvite: vi.fn(),
    onMessage: vi.fn(),
    onNotify: vi.fn(),
    onPrack: vi.fn(),
    onRefer: vi.fn()
  } as unknown as Mocked<Required<SessionDelegate>>;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  delegate.onAck.mockImplementation((request: IncomingAckRequest) => {
    return Promise.resolve();
  });
  return delegate;
}

/** Mocked subscription delegate factory function. */
export function makeMockSubscriptionDelegate(): Mocked<Required<SubscriptionDelegate>> {
  const delegate = { onNotify: vi.fn() } as unknown as Mocked<Required<SubscriptionDelegate>>;
  return delegate;
}

/** Mocked transport factory function. */
export function makeMockTransport(): Mocked<Transport> {
  const transport = { send: vi.fn() } as unknown as Mocked<Transport>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (transport.protocol as any) = "TEST";
  transport.send.mockReturnValue(Promise.resolve());
  return transport;
}

/** Mocked user agent core delegate factory function. */
export function makeMockUserAgentCoreDelegate(): Mocked<Required<UserAgentCoreDelegate>> {
  const delegate = { onInvite: vi.fn(), onMessage: vi.fn(), onNotify: vi.fn(), onRefer: vi.fn() } as unknown as Mocked<
    Required<UserAgentCoreDelegate>
  >;
  delegate.onInvite.mockImplementation((incomingRequest: IncomingInviteRequest) => {
    incomingRequest.trying();
  });
  return delegate;
}

/** Mocked UA factory function. */
export function makeMockUA(user: string, domain: string, displayName: string, transport: Transport): UserAgent {
  const log = new LoggerFactory();
  const viaHost = `${user}Host.invalid`;
  const contactURI = new URI("sip", createRandomToken(8), viaHost, undefined, { transport: "ws" });
  const ua = {
    publishers: {},
    registerers: {},
    sessions: {},
    subscriptions: {},
    contact: {
      pubGruu: undefined,
      tempGruu: undefined,
      uri: contactURI,
      toString: (): string => "<" + contactURI.toString() + ">"
    },
    configuration: {
      displayName,
      noAnswerTimeout: 60000, // ms
      sipjsId: createRandomToken(5),
      uri: new URI("sip", user, domain, undefined),
      userAgentString: `SIP.js/${displayName}`,
      viaHost
    },
    logger: log.getLogger("sip.ua"),
    transport,
    getLogger: (category: string, label?: string) => log.getLogger(category, label),
    getLoggerFactory: () => log,
    getSupportedResponseOptions: () => ["outbound"]
  } as unknown as UserAgent;
  if (!ua.configuration) {
    throw new Error("UA configuration undefined.");
  }
  if (!ua.configuration.uri || !(ua.configuration.uri instanceof URI)) {
    throw new Error("UA configuration uri undefined.");
  }
  return ua;
}

/** Hijacked from UserAgent.initCore() */
export function makeUserAgentCoreConfigurationFromUserAgent(ua: UserAgent): UserAgentCoreConfiguration {
  // supported options
  let supportedOptionTags: Array<string> = [];
  supportedOptionTags.push("outbound"); // TODO: is this really supported?
  if (ua.configuration.sipExtension100rel === SIPExtension.Supported) {
    supportedOptionTags.push("100rel");
  }
  if (ua.configuration.sipExtensionReplaces === SIPExtension.Supported) {
    supportedOptionTags.push("replaces");
  }
  if (ua.configuration.sipExtensionExtraSupported) {
    supportedOptionTags.push(...ua.configuration.sipExtensionExtraSupported);
  }
  if (!ua.configuration.hackAllowUnregisteredOptionTags) {
    supportedOptionTags = supportedOptionTags.filter((optionTag) => UserAgentRegisteredOptionTags[optionTag]);
  }
  supportedOptionTags = Array.from(new Set(supportedOptionTags)); // array of unique values

  // FIXME: TODO: This was ported, but this is and was just plain broken.
  const supportedOptionTagsResponse = supportedOptionTags.slice();
  if (ua.contact.pubGruu || ua.contact.tempGruu) {
    supportedOptionTagsResponse.push("gruu");
  }

  // core configuration
  const userAgentCoreConfiguration: UserAgentCoreConfiguration = {
    aor: ua.configuration.uri,
    contact: ua.contact,
    displayName: ua.configuration.displayName,
    loggerFactory: ua.getLoggerFactory(),
    hackViaTcp: ua.configuration.hackViaTcp,
    routeSet: ua.configuration.preloadedRouteSet,
    supportedOptionTags,
    supportedOptionTagsResponse,
    sipjsId: ua.configuration.sipjsId,
    userAgentHeaderFieldValue: ua.configuration.userAgentString,
    viaForceRport: ua.configuration.forceRport,
    viaHost: ua.configuration.viaHost,
    authenticationFactory: () => {
      const username = ua.configuration.authorizationUsername
        ? ua.configuration.authorizationUsername
        : ua.configuration.uri.user; // if authorization username not provided, use uri user as username
      const password = ua.configuration.authorizationPassword ? ua.configuration.authorizationPassword : undefined;
      const ha1 = ua.configuration.authorizationHa1 ? ua.configuration.authorizationHa1 : undefined;
      return new DigestAuthentication(ua.getLoggerFactory(), ha1, username, password);
    },
    transportAccessor: () => ua.transport
  };
  return userAgentCoreConfiguration;
}
