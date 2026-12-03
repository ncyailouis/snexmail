import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * One flat config for the whole workspace.
 *
 * The shared packages are deliberately runtime-neutral (they run inside both a
 * Next.js route handler and a Cloudflare Worker), so the globals below are the
 * union of Node, browser and worker globals. `apps/web` adds Next-specific
 * rules in its own config, which imports and extends this file.
 */
export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/dist/**",
      "**/build/**",
      "**/.wrangler/**",
      "**/.turbo/**",
      "**/coverage/**",
      "**/next-env.d.ts",
      "packages/database/migrations/**",
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: {
        ...globals.node,
        ...globals.browser,
        ...globals.worker,
      },
    },
    rules: {
      // Server code logs intentionally; never log secrets, but "no console" is
      // better enforced by review than by a blanket lint error.
      "no-console": "off",
      eqeqeq: ["error", "smart"],
      "no-var": "error",
      "prefer-const": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: ["**/test/**/*.{ts,tsx}", "**/*.test.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
);
