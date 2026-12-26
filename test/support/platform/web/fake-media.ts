import { SessionDescriptionHandlerFactoryOptions } from "../../../../lib/platform/web/index.js";

let audioContext: AudioContext | undefined;
let oscillator: OscillatorNode;

function tone(): MediaStreamTrack {
  if (!audioContext) {
    audioContext = new AudioContext();
    oscillator = audioContext.createOscillator();
    oscillator.start();
  }
  const destination = audioContext.createMediaStreamDestination();
  oscillator.connect(destination);
  return destination.stream.getAudioTracks()[0];
}

function picture(): MediaStreamTrack {
  const canvas = document.createElement("canvas");
  canvas.getContext("2d"); // without a context there is nothing to capture
  return canvas.captureStream().getVideoTracks()[0];
}

/** A continuous tone and an empty picture, without a device. To hold them back, put a spy on `get`. */
export const fakeMedia = {
  get: (constraints: MediaStreamConstraints): Promise<MediaStream> =>
    Promise.resolve(
      new MediaStream([...(constraints.audio ? [tone()] : []), ...(constraints.video ? [picture()] : [])])
    )
};

/** For `defaultSessionDescriptionHandlerFactory()`. */
export const fakeMediaStreamFactory = (constraints: MediaStreamConstraints): Promise<MediaStream> =>
  fakeMedia.get(constraints);

/** No STUN server, so that gathering candidates needs no network and is over at once. */
export const localIceOptions: SessionDescriptionHandlerFactoryOptions = {
  iceGatheringTimeout: 500,
  peerConnectionConfiguration: { iceServers: [] }
};
