/**
 * BroadSoft SDP Modifiers
 *
 * Rewrite the directions in a description to hold or to resume a call. The library does not use them any more.
 */

/**
 * SDP modifier for resuming a call from hold: sendonly → sendrecv, inactive → recvonly.
 *
 * @remarks
 * The transformation is applied to every direction attribute in the description
 * (session-level and media-level). A media section that was *originally* sendonly
 * for reasons unrelated to hold (e.g. a one-way stream) is also rewritten to
 * sendrecv. The `hold` option of the web session description handler does not
 * preserve such directions either.
 */
export function resumeModifier(description: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
  if (!description.sdp) {
    return Promise.resolve(description);
  }

  let sdp = description.sdp;

  sdp = sdp.replace(/a=sendonly\r\n/g, "a=sendrecv\r\n");
  sdp = sdp.replace(/a=inactive\r\n/g, "a=recvonly\r\n");

  return Promise.resolve({
    type: description.type,
    sdp: sdp
  });
}

/**
 * SDP modifier for placing a call on hold: sendrecv → sendonly, recvonly → inactive.
 *
 * If the description carries no direction attribute at all (implicit sendrecv),
 * an `a=sendonly` attribute is inserted after each media line, mirroring the
 * behavior of the platform web `holdModifier`.
 */
export function holdModifier(description: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
  if (!description.sdp) {
    return Promise.resolve(description);
  }
  let sdp = description.sdp;
  if (!/a=(sendrecv|sendonly|recvonly|inactive)/.test(sdp)) {
    sdp = sdp.replace(/(m=[^\r]*\r\n)/g, "$1a=sendonly\r\n");
  } else {
    sdp = sdp.replace(/a=sendrecv\r\n/g, "a=sendonly\r\n");
    sdp = sdp.replace(/a=recvonly\r\n/g, "a=inactive\r\n");
  }
  return Promise.resolve({ type: description.type, sdp });
}
