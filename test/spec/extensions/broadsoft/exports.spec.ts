import { describe, expect, it } from "vitest";
import * as OldPath from "../../../../lib/api/broadsoft/index.js";
import { BroadSoft } from "../../../../lib/index.js";

describe("BroadSoft exports", () => {
  it("has these values, no more and no less", () => {
    expect(Object.keys(BroadSoft).sort()).toStrictEqual([
      "BroadSoftEvent",
      "HoldAction",
      "TalkAction",
      "applyHoldAction",
      "applyTalkAction",
      "extractCallInfoHeaders",
      "getAutoAnswerDelay",
      "handleAutoAnswer",
      "handleRemoteControlNotification",
      "handleRemoteControlNotify",
      "hasAutoAnswer",
      "holdModifier",
      "isBroadSoftNotification",
      "isBroadSoftNotify",
      "parseCallInfoHeader",
      "parseEventHeader",
      "parseEventHeaderFromNotification",
      "parseNotifyBody",
      "parseNotifyBodyFromNotification",
      "resumeModifier",
      "shouldAutoAnswer"
    ]);
  });

  it("has the same ones at lib/api/broadsoft/index.js, which applications import directly", () => {
    const exported = (module: object): Array<[string, unknown]> =>
      Object.entries(module).sort(([a], [b]) => (a < b ? -1 : 1));
    const names = exported(OldPath).map(([name]) => name);
    expect(names).toStrictEqual(exported(BroadSoft).map(([name]) => name));
    exported(OldPath).forEach(([name, value], index) => expect(value, name).toBe(exported(BroadSoft)[index][1]));
  });
});
