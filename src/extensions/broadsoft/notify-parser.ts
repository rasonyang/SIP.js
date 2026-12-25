/**
 * BroadSoft NOTIFY Parser
 *
 * Reads the event and the action from a remote control NOTIFY (Event: talk, Event: hold).
 */

import { Notification } from "../../api/notification.js";
import { IncomingNotifyRequest } from "../../core/messages/methods/notify.js";
import {
  BroadSoftEvent,
  BroadSoftNotifyBody,
  HoldAction,
  HoldNotifyBody,
  TalkAction,
  TalkNotifyBody
} from "./types.js";

/**
 * The minimal shape of a NOTIFY message required for BroadSoft parsing.
 * Both `IncomingNotifyRequest.message` and `Notification.request` conform.
 */
export interface NotifyMessageLike {
  getHeader(name: string): string | undefined;
  body: string | undefined;
}

/**
 * Parse the Event header from a NOTIFY message.
 */
export function parseEventFromMessage(message: NotifyMessageLike): BroadSoftEvent | undefined {
  try {
    const eventHeader = message.getHeader("event");
    if (!eventHeader) {
      return undefined;
    }

    // Event header format: "talk" (may have parameters)
    const eventType = eventHeader.split(";")[0].trim().toLowerCase();

    if (eventType === BroadSoftEvent.Talk || eventType === BroadSoftEvent.Hold) {
      return eventType as BroadSoftEvent;
    }
  } catch (e) {
    return undefined;
  }

  return undefined;
}

/**
 * Parse the body of a NOTIFY message for BroadSoft events.
 *
 * Expected body format:
 * - For talk events: "talk" or "mute", or empty (defaults to "talk")
 * - For hold events: "hold" or empty
 *
 * Note: FreeSWITCH's uuid_phone_event sends NOTIFY with empty body.
 * When body is empty, Event: talk → TalkAction.Talk and Event: hold → HoldAction.Hold.
 */
export function parseBodyFromMessage(
  message: NotifyMessageLike,
  eventType: BroadSoftEvent
): BroadSoftNotifyBody | undefined {
  try {
    const body = message.body;
    const action = body ? body.trim().toLowerCase() : "";

    if (eventType === BroadSoftEvent.Talk) {
      // Empty body for talk event means talk (FreeSWITCH uuid_phone_event behavior)
      if (action === "" || action === TalkAction.Talk || action === TalkAction.Mute) {
        return {
          event: BroadSoftEvent.Talk,
          action: action === "" ? TalkAction.Talk : (action as TalkAction)
        } as TalkNotifyBody;
      }
    }

    if (eventType === BroadSoftEvent.Hold) {
      // Empty body or "hold" body both mean hold (FreeSWITCH uuid_phone_event sends empty body)
      if (action === "" || action === HoldAction.Hold) {
        return { event: BroadSoftEvent.Hold, action: HoldAction.Hold } as HoldNotifyBody;
      }
    }
  } catch (e) {
    return undefined;
  }

  return undefined;
}

/**
 * Parse the Event header from a NOTIFY request
 *
 * @param request - Incoming NOTIFY request
 * @returns The event type, or undefined if not parseable
 */
export function parseEventHeader(request: IncomingNotifyRequest): BroadSoftEvent | undefined {
  return parseEventFromMessage(request.message);
}

/**
 * Parse the body of a NOTIFY request for BroadSoft events
 *
 * @param request - Incoming NOTIFY request
 * @param eventType - The type of event (from Event header)
 * @returns Parsed notify body, or undefined if not parseable
 */
export function parseNotifyBody(
  request: IncomingNotifyRequest,
  eventType: BroadSoftEvent
): BroadSoftNotifyBody | undefined {
  return parseBodyFromMessage(request.message, eventType);
}

/**
 * Check if a NOTIFY request is a BroadSoft remote control event
 *
 * @param request - The incoming NOTIFY request
 * @returns True if this is a BroadSoft remote control event
 */
export function isBroadSoftNotify(request: IncomingNotifyRequest): boolean {
  return parseEventFromMessage(request.message) !== undefined;
}

/**
 * Parse the Event header from a Notification
 *
 * @param notification - The notification wrapper
 * @returns The event type, or undefined if not parseable
 */
export function parseEventHeaderFromNotification(notification: Notification): BroadSoftEvent | undefined {
  return parseEventFromMessage(notification.request);
}

/**
 * Parse the body of a Notification for BroadSoft events
 *
 * @param notification - The notification wrapper
 * @param eventType - The type of event (from Event header)
 * @returns Parsed notify body, or undefined if not parseable
 */
export function parseNotifyBodyFromNotification(
  notification: Notification,
  eventType: BroadSoftEvent
): BroadSoftNotifyBody | undefined {
  return parseBodyFromMessage(notification.request, eventType);
}

/**
 * Check if a Notification is a BroadSoft remote control event
 *
 * @param notification - The notification wrapper
 * @returns True if this is a BroadSoft remote control event
 */
export function isBroadSoftNotification(notification: Notification): boolean {
  return parseEventFromMessage(notification.request) !== undefined;
}
