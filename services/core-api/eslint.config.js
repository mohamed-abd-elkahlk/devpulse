import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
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
  { ignores: ["dist/**", "node_modules/**", "src/generated/**"] },
];
