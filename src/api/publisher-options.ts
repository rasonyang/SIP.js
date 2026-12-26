import { RequestParty } from "./request-party.js";

/**
 * Options for {@link Publisher} constructor.
 * @public
 */
export interface PublisherOptions {
  /**
   * Expire value for the published event.
   * @defaultValue 3600
   */
  expires?: number;
  /**
   * Array of extra headers added to the PUBLISH request message.
   */
  extraHeaders?: Array<string>;
  /** The URI and the display name in the From header. What is not given is taken from the user agent. */
  from?: RequestParty;
  /** The URI and the display name in the To header. Without a URI it has the target. */
  to?: RequestParty;
  /**
   * If set true, UA will gracefully unpublish for the event on UA close.
   * @defaultValue true
   */
  unpublishOnClose?: boolean;
}
