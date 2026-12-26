import { URI } from "../grammar/uri.js";
import { Body } from "../core/messages/body.js";
import { C } from "../core/messages/methods/constants.js";
import { Logger } from "../core/log/logger.js";
import { OutgoingRequestMessage } from "../core/messages/outgoing-request-message.js";
import { MessagerMessageOptions } from "./messager-message-options.js";
import { MessagerOptions } from "./messager-options.js";
import { displayNames } from "./request-party.js";
import { UserAgent } from "./user-agent.js";

/**
 * A messager sends a {@link Message} (outgoing MESSAGE).
 * @public
 */
export class Messager {
  private logger: Logger;
  private request: OutgoingRequestMessage;
  private userAgent: UserAgent;

  /**
   * Constructs a new instance of the `Messager` class.
   * @param userAgent - User agent. See {@link UserAgent} for details.
   * @param targetURI - Request URI identifying the target of the message.
   * @param content - Content for the body of the message.
   * @param contentType - Content type of the body of the message.
   * @param options - Options bucket. See {@link MessagerOptions} for details.
   */
  public constructor(
    userAgent: UserAgent,
    targetURI: URI,
    content: string,
    contentType = "text/plain",
    options: MessagerOptions = {}
  ) {
    // Logger
    this.logger = userAgent.getLogger("sip.Messager");

    // Extra headers
    const extraHeaders = (options.extraHeaders || []).slice();

    // Body
    const contentDisposition = "render";
    const body: Body = {
      contentDisposition,
      contentType,
      content
    };

    // Build the request
    this.request = userAgent.userAgentCore.makeOutgoingRequestMessage(
      C.MESSAGE,
      targetURI,
      options.from?.uri ?? userAgent.userAgentCore.configuration.aor,
      options.to?.uri ?? targetURI,
      displayNames(options.from, options.to),
      extraHeaders,
      body
    );

    // User agent
    this.userAgent = userAgent;
  }

  /**
   * Send the message.
   */
  public message(options: MessagerMessageOptions = {}): Promise<void> {
    this.userAgent.userAgentCore.request(this.request, options.requestDelegate);
    return Promise.resolve();
  }
}
