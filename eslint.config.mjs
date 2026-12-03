import { includeIgnoreFile } from "@eslint/compat";
import js from "@eslint/js";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import { fileURLToPath } from "node:url";

const gitignorePath = fileURLToPath(new URL(".gitignore", import.meta.url));
const repoRoot = fileURLToPath(new URL(".", import.meta.url));

export default [
  includeIgnoreFile(gitignorePath),
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx}"],
    languageOptions: {
      ecmaVersion: "latest",
      parser: tsParser,
      sourceType: "module",
    },
    plugins: {
      "@typescript-eslint": tsPlugin,
    },
    rules: {
      ...js.configs.recommended.rules,
      "no-undef": "off",
      "no-unused-vars": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", caughtErrors: "none" },
      ],
    },
  },

  // ADR 0017: exactly one place constructs the Coding Agent Workspace. The
  // basePath is the repo root because the coding-agent lint script passes
  // `--config ../../eslint.config.mjs`, which makes ESLint's default basePath
  // the package cwd instead of the config file's directory. Tests live outside
  // `src/`, so they may build their own workspaces.
  {
    basePath: repoRoot,
    files: ["packages/coding-agent/src/**/*.{ts,tsx}"],
    ignores: [
      "packages/coding-agent/src/workspace/create-coding-agent-workspace.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "NewExpression[callee.name='CodingAgentWorkspace']",
          message:
            "Do not construct CodingAgentWorkspace directly; use createCodingAgentWorkspace(config) so the worker has exactly one workspace per process.",
        },
      ],
    },
  },
];
