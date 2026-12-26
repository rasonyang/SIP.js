import { vi, type Mocked } from "vitest";
import {
  BodyAndContentType,
  Session,
  SessionDescriptionHandler,
  SessionDescriptionHandlerFactory
} from "../../lib/api/index.js";

export function makeMockSessionDescriptionHandler(name: string, id: number): Mocked<SessionDescriptionHandler> {
  let closed = false;
  let state: "stable" | "has-local-offer" | "has-remote-offer" = "stable";
  const sdh = {
    close: vi.fn(),
    getDescription: vi.fn(),
    hasDescription: vi.fn(),
    rollbackDescription: vi.fn(),
    setDescription: vi.fn(),
    sendDtmf: vi.fn()
  } as unknown as Mocked<Required<SessionDescriptionHandler>>;

  // Hacky properties to test failure cases...
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const obj = sdh as any;
  obj.getDescriptionRejectOnce = undefined;
  obj.getDescriptionUndefinedBodyOnce = undefined;
  // When truthy, the next getDescription() stays pending until getDescriptionRelease() is called.
  obj.getDescriptionHoldOnce = undefined;
  obj.getDescriptionRelease = undefined;
  obj.setDescriptionRejectOnce = undefined;
  obj.setDescriptionWaitOnce = undefined;

  sdh.close.mockImplementation(() => {
    // console.warn(`SDH.close[${name}][${id}]`);
    // TODO:
    // Throwing here is only helpful for debugging as it will cause the test to fail.
    // In the current version of Jasmie It will simple go as an uncaught.
    // if (closed) {
    //   throw new Error(`close[${name}][${id}] Already closed`);
    // }
    closed = true;
    return;
  });

  sdh.getDescription.mockImplementation(() => {
    if (closed) {
      throw new Error(`SDH.getDescription[${name}][${id}] SDH closed`);
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((sdh as any).getDescriptionRejectOnce) {
      // hacky
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (sdh as any).getDescriptionRejectOnce = undefined;
      return Promise.reject(new Error(`SDH.getDescription[${name}][${id}] SDH test failure`));
    }

    const fromState = state;
    const contentType = "application/sdp";
    let body: string;
    switch (state) {
      case "stable":
        state = "has-local-offer";
        body = "SDP OFFER";
        break;
      case "has-local-offer":
        throw new Error(`SDH.getDescription[${name}][${id}] ${fromState} => ${state} Invalid SDH state transition`);
      case "has-remote-offer":
        state = "stable";
        body = "SDP ANSWER";
        break;
      default:
        throw new Error("Unknown SDH state");
    }
    // console.warn(`getDescription[${name}] ${fromState} => ${state}`);
    const bodyObj: BodyAndContentType = { contentType, body };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((sdh as any).getDescriptionUndefinedBodyOnce) {
      // hacky
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (sdh as any).getDescriptionUndefinedBodyOnce = undefined;
      bodyObj.body = "";
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((sdh as any).getDescriptionHoldOnce) {
      // hacky
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (sdh as any).getDescriptionHoldOnce = undefined;
      return new Promise<BodyAndContentType>((resolve) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (sdh as any).getDescriptionRelease = (): void => resolve(bodyObj);
      });
    }

    return Promise.resolve().then(() => {
      return bodyObj;
    });
  });

  sdh.hasDescription.mockImplementation((contentType: string): boolean => {
    if (closed) {
      throw new Error(`SDH.hasDescription[${name}][${id}] SDH closed`);
    }
    return contentType === "application/sdp";
  });

  sdh.rollbackDescription.mockImplementation(() => {
    if (closed) {
      throw new Error(`SDH.rollbackDescription[${name}][${id}] SDH closed`);
    }
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const fromState = state;
    switch (state) {
      case "stable":
        // throw new Error(`SDH.rollbackDescription[${name}][${id}] ${fromState} => ${state} Invalid SDH state transition`);
        state = "stable";
        break;
      case "has-local-offer":
        state = "stable";
        break;
      case "has-remote-offer":
        state = "stable";
        break;
      default:
        throw new Error("Unknown SDH state");
    }
    // console.warn(`SDH.rollbackDescription[${name}][${id}] ${fromState} => ${state}`);
    return Promise.resolve().then(() => {
      return;
    });
  });

  sdh.setDescription.mockImplementation((sdp: string) => {
    if (closed) {
      throw new Error(`SDH.setDescription[${name}][${id}] SDH closed`);
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((sdh as any).setDescriptionRejectOnce) {
      // hacky
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (sdh as any).setDescriptionRejectOnce = undefined;
      return Promise.reject(new Error(`SDH.setDescription[${name}][${id}] SDH test failure`));
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((sdh as any).setDescriptionWaitOnce) {
      // hacky
      const timeout = 1;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (sdh as any).setDescriptionWaitOnce = undefined;
      return new Promise((resolve) => {
        setTimeout(() => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (sdh as any).setDescription().then(() => resolve());
        }, timeout);
      });
    }

    const fromState = state;
    switch (state) {
      case "stable":
        if (sdp === "SDP ANSWER") {
          throw new Error(
            `SDH.setDescription[${name}][${id}] ${fromState} => ${state} Invalid SDH state transition - expected offer`
          );
        }
        state = "has-remote-offer";
        break;
      case "has-local-offer":
        if (sdp === "SDP OFFER") {
          throw new Error(
            `SDH.setDescription[${name}][${id}] ${fromState} => ${state} Invalid SDH state transition - expected answer`
          );
        }
        state = "stable";
        break;
      case "has-remote-offer":
        throw new Error(`SDH.setDescription[${name}][${id}] ${fromState} => ${state} Invalid SDH state transition`);
      default:
        throw new Error("Unknown SDH state");
    }
    // console.warn(`SDH.setDescription[${name}][${id}] ${fromState} => ${state}`);
    return Promise.resolve().then(() => {
      return;
    });
  });

  // console.warn(`SDH.make[${name}][${id}]`);
  return sdh;
}

export function makeMockSessionDescriptionHandlerFactory(
  name: string,
  id = 0,
  store?: Array<Mocked<SessionDescriptionHandler>>
): SessionDescriptionHandlerFactory {
  const factory = (
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    session: Session,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    options?: object
  ): Mocked<SessionDescriptionHandler> => {
    const mock = makeMockSessionDescriptionHandler(name, id++);
    if (store) {
      store.push(mock);
    }
    return mock;
  };
  return factory;
}
