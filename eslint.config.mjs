import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import { defineConfig } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

const sshOnlyInRunner = "Only apps/runner may open SSH/SFTP connections (docs/ARCHITECTURE.md).";
const noLocalShell =
  "Remote commands run as argv over ssh2 from the allowlist in packages/shared/src/commands.ts, never through a local shell.";

const noRawSql =
  "Database access only through Prisma's query API: no $queryRawUnsafe / $executeRawUnsafe (security rule 4).";
const onlyApiTouchesDb = "Only apps/api talks to the database (docs/ARCHITECTURE.md).";
const noDynamicCode = "No dynamic code execution: nothing built from text runs here.";

/** Local shells and process launchers: nobody builds a command line from text (rule 2). */
const shellPaths = [
  { name: "child_process", message: noLocalShell },
  { name: "node:child_process", message: noLocalShell },
  { name: "execa", message: noLocalShell },
  { name: "cross-spawn", message: noLocalShell },
  { name: "shelljs", message: noLocalShell },
  { name: "node:vm", message: noDynamicCode },
  { name: "vm", message: noDynamicCode },
];
const shellPatterns = [
  { group: ["child_process/*", "node:child_process/*"], message: noLocalShell },
];

/** Remote-access libraries, including their sub-paths: runner only (rule 1). */
const remoteAccessPaths = [
  { name: "ssh2", message: sshOnlyInRunner },
  { name: "ssh2-sftp-client", message: sshOnlyInRunner },
  { name: "ssh2-streams", message: sshOnlyInRunner },
  { name: "node-ssh", message: sshOnlyInRunner },
  { name: "basic-ftp", message: sshOnlyInRunner },
];
const remoteAccessPatterns = [
  { group: ["ssh2/*", "ssh2-*", "basic-ftp/*"], message: sshOnlyInRunner },
];

/** The database client: api only. */
const databasePaths = [
  { name: "pg", message: onlyApiTouchesDb },
  { name: "@prisma/client", message: onlyApiTouchesDb },
  { name: "prisma", message: onlyApiTouchesDb },
];
const databasePatterns = [
  { group: ["@prisma/*", "**/generated/prisma/**"], message: onlyApiTouchesDb },
];

export default defineConfig(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      "**/coverage/**",
      "**/next-env.d.ts",
      "apps/api/src/generated/**",
    ],
  },
  js.configs.recommended,
  tseslint.configs.strict,
  {
    languageOptions: { globals: globals.node },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [...shellPaths, ...remoteAccessPaths, ...databasePaths],
          patterns: [...shellPatterns, ...remoteAccessPatterns, ...databasePatterns],
        },
      ],
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[property.name=/^\\$(query|execute)RawUnsafe$/]",
          message: noRawSql,
        },
      ],
    },
  },
  {
    // The runner may open SSH/SFTP/FTP connections; everything else stays banned.
    files: ["apps/runner/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...shellPaths, ...databasePaths],
          patterns: [...shellPatterns, ...databasePatterns],
        },
      ],
    },
  },
  {
    // The API owns the database: Prisma is allowed here, SSH and shells are not.
    files: ["apps/api/**/*.ts", "apps/api/prisma.config.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...shellPaths, ...remoteAccessPaths],
          patterns: [...shellPatterns, ...remoteAccessPatterns],
        },
      ],
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "@next/next": nextPlugin, "react-hooks": reactHooks },
    settings: { next: { rootDir: "apps/web" } },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
);
