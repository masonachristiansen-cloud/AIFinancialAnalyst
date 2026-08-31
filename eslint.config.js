import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import react from "eslint-plugin-react";

export default [
  { ignores: ["dist", "reference", "node_modules"] },
  {
    files: ["src/**/*.{js,jsx}", "shared/**/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      globals: globals.browser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        sourceType: "module",
      },
    },
    plugins: { "react-hooks": reactHooks, react },
    rules: {
      ...js.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      // marks components and values referenced only from JSX as used
      "react/jsx-uses-react": "error",
      "react/jsx-uses-vars": "error",
      "no-unused-vars": ["warn", { varsIgnorePattern: "^[A-Z_]", argsIgnorePattern: "^_" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    files: ["api/**/*.{js,mjs}", "server/**/*.mjs", "shared/**/*.js", "test/**/*.mjs", "vite.config.js"],
    languageOptions: {
      ecmaVersion: "latest",
      // the smoke test is a node script whose page.evaluate() callbacks are
      // serialised and run in the browser, so it legitimately uses both
      globals: { ...globals.node, ...globals.browser },
      parserOptions: { sourceType: "module" },
    },
    rules: {
      ...js.configs.recommended.rules,
      // `const { usage: _usage, ...safe } = result` is how a field is dropped
      // from an object before it is serialised; that is not an unused variable.
      "no-unused-vars": ["error", { ignoreRestSiblings: true, argsIgnorePattern: "^_" }],
    },
  },
];
