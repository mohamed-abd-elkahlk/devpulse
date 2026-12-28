import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Type-aware parser pinned to THIS package's tsconfig (root/editor-level
    // ESLint runs otherwise guess between the workspace tsconfig.json files).
    // Tooling files (root *.js/*.mjs configs, Playwright e2e under tests/e2e)
    // are excluded from tsconfig.json, so allow them in the default project.
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["*.js", "*.mjs", "tests/e2e/*.mjs", "tests/e2e/*.ts"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // Tooling/e2e files above run in Node, not the browser.
    files: ["*.js", "*.mjs", "tests/e2e/*.mjs", "tests/e2e/*.ts"],
    languageOptions: { globals: { process: "readonly" } },
  },
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts"] },
];
