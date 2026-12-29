/**
 * Transport options.
 * @public
 */
export interface TransportOptions {
  /**
   * URL of WebSocket server to connect with. For example, "wss://localhost:8080".
   */
  server: string;

  /**
   * Seconds to wait for WebSocket to connect before giving up.
   * @defaultValue `5`
   */
  connectionTimeout?: number;

  /**
   * Seconds between keep-alives (a double CRLF) sent to the server. The actual interval is 80% to 100% of it.
   * With `0` nothing is sent.
   * @defaultValue `0`
   */
  keepAliveInterval?: number;

  /**
   * Seconds to wait for an answer to a keep-alive (a single CRLF, or any other message).
   * If nothing arrives in time, the connection is lost: the transport disconnects with an error.
   * This needs a server which has answered a keep-alive on the same connection before.
   * A server which never answers is never taken for lost.
   * @defaultValue `10`
   */
  keepAliveDebounce?: number;

  /**
   * If true, messages sent and received by the transport are logged.
   * @defaultValue `true`
   */
  traceSip?: boolean;
}
