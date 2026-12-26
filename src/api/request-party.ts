import { OutgoingRequestMessageOptions } from "../core/messages/outgoing-request-message.js";
import { URI } from "../grammar/uri.js";

/**
 * The URI and the display name in the From or the To header of a request.
 * @public
 */
export interface RequestParty {
  /** The URI. {@link UserAgent.makeURI} makes one from a string. */
  uri?: URI;
  /** The display name. An empty string sends none. */
  displayName?: string;
}

/**
 * The options of a request message for the display names. They have only names which are given, as an undefined one
 * would hide the display name of the user agent.
 * @internal
 */
export function displayNames(from?: RequestParty, to?: RequestParty): OutgoingRequestMessageOptions {
  return {
    ...(from?.displayName !== undefined && { fromDisplayName: from.displayName }),
    ...(to?.displayName !== undefined && { toDisplayName: to.displayName })
  };
}
