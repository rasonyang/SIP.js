import { RequestParty } from "./request-party.js";

/**
 * Options for {@link Messager} constructor.
 * @public
 */
export interface MessagerOptions {
  /** Array of extra headers added to the MESSAGE. */
  extraHeaders?: Array<string>;
  /** The URI and the display name in the From header. What is not given is taken from the user agent. */
  from?: RequestParty;
  /** The URI and the display name in the To header. Without a URI it has the target. */
  to?: RequestParty;
}
