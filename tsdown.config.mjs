import { readFileSync } from "node:fs";
import { defineConfig } from "tsdown";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const banner = readFileSync(new URL("./build/banner.txt", import.meta.url), "utf8")
  .replace("{version}", version)
  .replace("{year}", new Date().getFullYear());

const bundle = (file, minify) => ({
  name: "dist",
  entry: { sip: "src/index.ts" },
  platform: "browser",
  target: "es2017",
  tsconfig: "src/tsconfig.json",
  format: "umd",
  globalName: "SIP",
  outDir: "dist",
  clean: false, // the two bundles are built side by side
  dts: false,
  minify,
  banner: `/*!\n${banner}*/`,
  // A page may load the bundle without a charset.
  outputOptions: { entryFileNames: file, charset: "ascii" },
  checks: { circularDependency: true },
  failOnWarn: true
});

export default defineConfig([bundle("sip.js", false), bundle("sip.min.js", true)]);
