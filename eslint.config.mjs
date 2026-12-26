import { fixupPluginRules } from "@eslint/compat";
import js from "@eslint/js";
import prettier from "eslint-plugin-prettier/recommended";
import treeShaking from "eslint-plugin-tree-shaking";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  // Only TypeScript is linted. Without the first pattern ESLint also takes .js, .cjs and .mjs.
  globalIgnores(["**/*.{js,cjs,mjs}", "build", "demo/dist", "dist", "docs", "lib", "src/grammar/pegjs/dist"]),
  {
    files: ["**/*.ts"],
    extends: [js.configs.recommended, tseslint.configs.recommended, prettier],
    plugins: { "tree-shaking": fixupPluginRules(treeShaking) },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-console": "error",
      // The options of the public API are interfaces, also when they are empty.
      "@typescript-eslint/no-empty-object-type": ["error", { allowInterfaces: "always" }],
      // a && a() is the style of this code.
      "@typescript-eslint/no-unused-expressions": ["error", { allowShortCircuit: true, allowTernary: true }],
      // No longer among the recommended rules.
      "@typescript-eslint/adjacent-overload-signatures": "error",
      "@typescript-eslint/no-empty-function": "error",
      "@typescript-eslint/no-inferrable-types": "error",
      "@typescript-eslint/no-non-null-assertion": "warn",
      "tree-shaking/no-side-effects-in-initialization": "error"
    }
  },
  {
    files: ["src/core/**/*.ts", "src/api/**/*.ts"],
    ignores: ["src/api/broadsoft/index.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: ["**/extensions/**", "**/broadsoft/**"] }] }
  },
  {
    files: ["demo/**/*.ts", "test/**/*.ts"],
    rules: { "tree-shaking/no-side-effects-in-initialization": "off" }
  }
]);
