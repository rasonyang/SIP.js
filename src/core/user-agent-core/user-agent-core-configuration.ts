import { URI } from "../../grammar/uri.js";
import { LoggerFactory } from "../log/logger-factory.js";
import { DigestAuthentication } from "../messages/digest-authentication.js";
import { Transport } from "../transport.js";

/**
 * Contact.
 * @remarks
 * https://tools.ietf.org/html/rfc3261#section-8.1.1.8
 * This is ported from UA.contact.
 * FIXME: TODO: This is not a great rep for Contact
 * and is used in a kinda hacky way herein.
 * @public
 */
export interface Contact {
  pubGruu: URI | undefined;
  tempGruu: URI | undefined;
  uri: URI;
  toString: (options?: { anonymous?: boolean; outbound?: boolean; register?: boolean }) => string;
}

/**
 * User Agent Core configuration.
 * @public
 */
export interface UserAgentCoreConfiguration {
  /**
   * Address-of-Record (AOR).
   * @remarks
   * https://tools.ietf.org/html/rfc3261#section-6
   */
  aor: URI;

  /**
   * Contact.
   * @remarks
   * https://tools.ietf.org/html/rfc3261#section-8.1.1.8
   */
  contact: Contact;

  /**
   * From header display name.
   */
  displayName: string;

  /**
   * Logger factory.
   */
  loggerFactory: LoggerFactory;

  /**
   * Force Via header field transport to TCP.
   */
  hackViaTcp: boolean;

  /**
   * Preloaded route set.
   */
  routeSet: Array<string>;

  /**
   * The events of a NOTIFY with which the server controls the phone.
   * @remarks
   * Such a NOTIFY is assigned to a dialog by its Call-ID and From tag if its To tag matches none.
   * If undefined, `talk` and `hold`.
   */
  remoteControlEvents?: Array<string>;

  /**
   * Unique instance id.
   */
  sipjsId: string;

  /**
   * Option tags of supported SIP extensions.
   */
  supportedOptionTags: Array<string>;

  /**
   * Option tags of supported SIP extensions.
   * Used in responses.
   * @remarks
   * FIXME: Make this go away.
   */
  supportedOptionTagsResponse: Array<string>;

  /**
   * User-Agent header field value.
   * @remarks
   * https://tools.ietf.org/html/rfc3261#section-20.41
   */
  userAgentHeaderFieldValue: string | undefined;

  /**
   * Force use of "rport" Via header field parameter.
   * @remarks
   * https://www.ietf.org/rfc/rfc3581.txt
   */
  viaForceRport: boolean;

  /**
   * Via header field host name or network address.
   * @remarks
   * The Via header field indicates the path taken by the request so far
   * and indicates the path that should be followed in routing responses.
   */
  viaHost: string;

  /**
   * Digest authentication factory.
   * @remarks
   * Called once for each outgoing request which is challenged.
   * If it returns `undefined`, the request is not authenticated.
   */
  authenticationFactory(): DigestAuthentication | undefined;

  /**
   * JWT authorization factory.
   * @remarks
   * If defined, called synchronously before each outgoing SIP request to
   * obtain the current Bearer token. The returned value is set as the
   * `Authorization: Bearer <token>` header on the outgoing request.
   *
   * When provided, takes precedence over digest authentication for the
   * initial request attempt. The implementation is responsible for token
   * caching and proactive refresh; the SIP stack treats this as a pure
   * getter and does not manage token lifecycle.
   *
   * If the server responds with 401, the factory is called once more to
   * allow the implementation to return a refreshed token before retrying.
   */
  authorizationJwtFactory?(): string;

  /**
   * Transport accessor.
   * @remarks
   * Called each time the core needs the transport, which is an error while it returns `undefined`.
   */
  transportAccessor(): Transport | undefined;
}
