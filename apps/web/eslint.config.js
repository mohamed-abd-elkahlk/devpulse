import js from "@eslint/js";
import tseslint from "typescript-eslint";
import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Source files carry eslint-disable comments for these rules (intentional
    // omissions documented at the call sites); the plugins must be configured
    // for those directives to resolve.
    plugins: {
      "@next/next": nextPlugin,
      "react-hooks": reactHooks,
    },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    // Type-aware parser pinned to THIS package's tsconfig (root/editor-level
    // ESLint runs otherwise guess between the workspace tsconfig.json files).
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts"] },
];
