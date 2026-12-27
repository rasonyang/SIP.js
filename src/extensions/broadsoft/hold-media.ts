/**
 * BroadSoft Hold Media
 *
 * Pauses the media which is sent during a hold. The only part of the extension which knows the peer connection.
 */

import { Session } from "../../api/session.js";

/** The peer connections which pauseSendingWhileHeld() watches. */
const watched = new WeakSet<RTCPeerConnection>();

/**
 * Sends no media while the call is held, and sends again as soon as it is not, whoever resumes the call.
 *
 * A held call is `sendonly`, so the microphone would be sent to the peer. The tracks are left alone, since whether they
 * are enabled is how the application mutes.
 */
export function pauseSendingWhileHeld(session: Session): void {
  // Only the web session description handler has a peer connection.
  const handler = session.sessionDescriptionHandler as { peerConnection?: RTCPeerConnection } | undefined;
  const peerConnection = handler?.peerConnection;
  if (!peerConnection || watched.has(peerConnection)) {
    return;
  }
  const update = (): void => {
    if (peerConnection.signalingState !== "stable") {
      return;
    }
    // If the re-INVITE has been refused, the session has restored the prior options by now.
    const hold = (session.sessionDescriptionHandlerOptionsReInvite as { hold?: boolean }).hold === true;
    peerConnection.getTransceivers().forEach(({ sender, direction, currentDirection }) => {
      if (direction === "stopped") {
        return;
      }
      // The application may have resumed the call with resumeModifier, which leaves the option in force.
      const held = hold && currentDirection !== "sendrecv";
      const parameters = sender.getParameters();
      parameters.encodings.forEach((encoding) => (encoding.active = !held));
      sender.setParameters(parameters).catch((error: Error) => {
        session.userAgent
          .getLogger("sip.BroadSoft")
          .warn(`Failed to ${held ? "pause" : "resume"} sending: ${error.message}`);
      });
    });
    if (!hold) {
      peerConnection.removeEventListener("signalingstatechange", update);
      watched.delete(peerConnection);
    }
  };
  peerConnection.addEventListener("signalingstatechange", update);
  watched.add(peerConnection);
}
