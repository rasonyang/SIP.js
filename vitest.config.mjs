import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// The specs move here from Karma folder by folder (#24). What is not listed here still runs there, see karma.conf.cjs.
// `silent`, as the library logs thousands of lines.
const common = { restoreMocks: true, testTimeout: 10000, hookTimeout: 10000, silent: true };
export default defineConfig({
  test: {
    projects: [
      { test: { ...common, name: "node", environment: "node", include: ["test/spec/{core,api}/**/*.spec.ts"] } },
      {
        test: {
          ...common,
          name: "browser",
          include: [],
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
