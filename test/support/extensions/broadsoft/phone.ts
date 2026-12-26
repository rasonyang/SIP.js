import { vi } from "vitest";
import { BroadSoft, Invitation, Session, UserAgentOptions } from "../../../../lib/index.js";
import { SwitchFake } from "../../api/switch-fake.js";
import { makeUserFake, UserFake } from "../../user-fake.js";

/** A phone, which is the whole library with an application like the one in the README of the extension, and its peer. */
export interface Phone {
  phone: UserFake;
  peer: SwitchFake;
  /** The sessions of the phone, in the order they came or were made. */
  sessions: Array<Session>;
  /** What the callbacks of the application were told, and the errors which the extension has logged. */
  events: Array<string>;
  /** What handleRemoteControlNotification() resolved with. */
  handled: Array<boolean>;
  autoAnswer: BroadSoft.AutoAnswerOptions;
  scheduled: Array<BroadSoft.AutoAnswerHandle | false>;
  /** Has the application handle the NOTIFY requests of the session, as it does by itself for an incoming call. */
  onNotify: (session: Session) => void;
}

export async function startPhone(options: UserAgentOptions = {}): Promise<Phone> {
  const sessions: Phone["sessions"] = [];
  const events: Phone["events"] = [];
  const handled: Phone["handled"] = [];
  const scheduled: Phone["scheduled"] = [];

  const phone = await makeUserFake("bob", "example.com", "Bob", options);
  const logger = phone.userAgent.getLogger("BroadSoft");
  vi.spyOn(logger, "error").mockImplementation((message) => events.push(`error: ${message}`));

  const autoAnswer: BroadSoft.AutoAnswerOptions = {
    enabled: true,
    onBeforeAutoAnswer: (delay): number => events.push(`before auto-answer: ${delay}`),
    onAfterAutoAnswer: (): number => events.push("after auto-answer"),
    logger
  };

  function onNotify(session: Session): void {
    const options: BroadSoft.RemoteControlOptions = {
      enabled: true,
      onTalkEvent: (action) => events.push(`talk event: ${action}`),
      onHoldEvent: (action) => events.push(`hold event: ${action}`),
      logger
    };
    session.delegate = {
      onNotify: (notification): void => {
        if (BroadSoft.isBroadSoftNotification(notification)) {
          BroadSoft.handleRemoteControlNotification(session, notification, options).then((result) =>
            handled.push(result)
          );
        } else {
          events.push(`other event: ${notification.request.getHeader("event")}`);
        }
        notification.accept();
      }
    };
  }

  phone.userAgent.delegate = {
    onInvite: (invitation: Invitation): void => {
      sessions.push(invitation);
      onNotify(invitation);
      scheduled.push(BroadSoft.handleAutoAnswer(invitation, autoAnswer));
    }
  };
  return { phone, peer: new SwitchFake(phone), sessions, events, handled, autoAnswer, scheduled, onNotify };
}
