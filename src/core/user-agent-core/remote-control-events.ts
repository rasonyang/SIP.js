/**
 * The events of a NOTIFY with which a server controls a phone: to answer or resume a call, and to hold it.
 * @remarks
 * This is the default of the setting `remoteControlEvents`.
 */
export const defaultRemoteControlEvents: Array<string> = ["talk", "hold"];

/**
 * Returns true if the event is one of those with which a server controls a phone.
 * @param event - Event type without parameters. The case does not matter.
 * @param remoteControlEvents - The events to compare it with.
 */
export function isRemoteControlEvent(
  event: string | undefined,
  remoteControlEvents: Array<string> = defaultRemoteControlEvents
): boolean {
  return (
    event !== undefined &&
    remoteControlEvents.some((remoteControlEvent) => remoteControlEvent.toLowerCase() === event.toLowerCase())
  );
}
