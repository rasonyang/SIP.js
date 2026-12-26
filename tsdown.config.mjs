import { readFileSync } from "node:fs";
import { defineConfig } from "tsdown";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const banner = readFileSync(new URL("./build/banner.txt", import.meta.url), "utf8")
  .replace("{version}", version)
  .replace("{year}", new Date().getFullYear());

const common = {
  platform: "browser",
  target: "es2022",
  tsconfig: "src/tsconfig.json",
  checks: { circularDependency: true },
  failOnWarn: true
};

const lib = {
  ...common,
  name: "lib",
  entry: ["src/**/*.ts"],
  root: "src",
  unbundle: true, // one file for each file in src, as applications import from lib/ directly
  format: "esm",
  outDir: "lib",
  dts: true,
  treeshake: false,
  minify: false,
  // Types may import each other in a circle. Only the code may not.
  suppressWarnings: /Circular dependency: \S+\.d\.ts/
};

const bundle = (file, minify) => ({
  ...common,
  name: "dist",
  entry: { sip: "src/index.ts" },
  format: "umd",
  globalName: "SIP",
  outDir: "dist",
  clean: false, // the two bundles are built side by side
  dts: false,
  minify,
  banner: `/*!\n${banner}*/`,
  // A page may load the bundle without a charset.
  outputOptions: { entryFileNames: file, charset: "ascii" }
});

// A page loads a demo with a classic script, so each is one file.
const demo = (name) => ({
  ...common,
  name: "demo",
  tsconfig: "demo/tsconfig.json",
  entry: { [name]: `demo/${name}.ts` },
  format: "iife",
  outDir: "demo/dist",
  clean: false, // the demos are built side by side
  dts: false,
  sourcemap: "inline",
  outputOptions: { entryFileNames: "[name].js" }
});

export default defineConfig([
  lib,
  bundle("sip.js", false),
  bundle("sip.min.js", true),
  ...["demo-1", "demo-2", "demo-3", "demo-broadsoft"].map(demo)
]);
