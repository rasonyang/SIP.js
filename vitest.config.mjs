import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

const common = { restoreMocks: true, testTimeout: 10000, hookTimeout: 10000 };
// The specs which need WebRTC, and so a browser.
const webrtc = [
  "test/spec/extensions/broadsoft/sip-messages-media.spec.ts",
  "test/spec/platform/web/{broadsoft-hold-talk,redirected-reinvite,refused-reinvite,session-description-handler,session-manager-hold}.spec.ts"
];

export default defineConfig({
  test: {
    silent: true, // the library logs thousands of lines
    projects: [
      {
        test: {
          ...common,
          name: "node",
          environment: "node",
          include: ["test/spec/**/*.spec.ts"],
          exclude: webrtc
        }
      },
      {
        test: {
          ...common,
          name: "browser",
          include: webrtc,
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            provider: playwright({
              launchOptions: {
                channel: "chrome", // the installed one, so nothing is downloaded
                // Fake camera and microphone, no question whether they may be used, and an AudioContext runs without a click.
                args: [
                  "--use-fake-ui-for-media-stream",
                  "--use-fake-device-for-media-stream",
                  "--autoplay-policy=no-user-gesture-required"
                ]
              }
            }),
            instances: [{ browser: "chromium" }]
          }
        }
      }
    ]
  }
});
