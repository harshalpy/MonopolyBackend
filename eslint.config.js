import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import { importX } from "eslint-plugin-import-x";
import prettier from "eslint-config-prettier/flat";
import perfectionist from "eslint-plugin-perfectionist";
import { defineConfig, globalIgnores } from "eslint/config";
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript";

const singleLineComments = {
    meta: {
        type: "suggestion",
        docs: { description: "Allow only one-line comments placed above the code they explain" },
        schema: [],
        messages: {
            multiline:
                "Keep comments to one short line; extract or rename code instead of explaining it.",
            trailing: "Put the comment on its own line above the code it explains.",
        },
    },
    create(context) {
        const { sourceCode } = context;
        const isDirective = (comment) =>
            comment.value.startsWith("/") ||
            /^\s*(eslint|@ts-|prettier-ignore)/.test(comment.value);
        const isJsxOnly = (before, after, comment) =>
            before?.value === "{" &&
            after?.value === "}" &&
            before.loc.end.line === comment.loc.start.line &&
            after.loc.start.line === comment.loc.end.line;
        return {
            Program() {
                let previous;
                for (const comment of sourceCode.getAllComments()) {
                    if (isDirective(comment)) continue;
                    const before = sourceCode.getTokenBefore(comment, { includeComments: false });
                    const after = sourceCode.getTokenAfter(comment, { includeComments: false });
                    const stacked =
                        previous?.type === "Line" &&
                        comment.type === "Line" &&
                        comment.loc.start.line === previous.loc.end.line + 1;
                    if (comment.loc.start.line !== comment.loc.end.line || stacked) {
                        context.report({ loc: comment.loc, messageId: "multiline" });
                    } else if (
                        before?.loc.end.line === comment.loc.start.line &&
                        !isJsxOnly(before, after, comment)
                    ) {
                        context.report({ loc: comment.loc, messageId: "trailing" });
                    }
                    previous = comment;
                }
            },
        };
    },
};

export default defineConfig([
    globalIgnores(["dist/", "coverage/", "src/db/migrations/", ".agents/"]),
    js.configs.recommended,
    tseslint.configs.strictTypeChecked,
    tseslint.configs.stylisticTypeChecked,
    importX.flatConfigs.recommended,
    importX.flatConfigs.typescript,
    {
        languageOptions: {
            globals: globals.node,
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname,
            },
        },
        settings: {
            "import-x/resolver-next": [createTypeScriptImportResolver({ alwaysTryTypes: true })],
        },
        rules: {
            "@typescript-eslint/no-unused-vars": [
                "error",
                {
                    argsIgnorePattern: "^_",
                    varsIgnorePattern: "^_",
                    caughtErrorsIgnorePattern: "^_",
                },
            ],
            "@typescript-eslint/consistent-type-imports": [
                "error",
                {
                    fixStyle: "inline-type-imports",
                },
            ],
            "@typescript-eslint/no-import-type-side-effects": "error",
            "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
            "@typescript-eslint/switch-exhaustiveness-check": "error",
            "no-console": "error",
            "complexity": ["error", 12],
            "max-depth": ["error", 4],
            "max-params": ["error", 4],
            "max-nested-callbacks": ["error", 4],
            "max-lines": ["error", { max: 400, skipBlankLines: true, skipComments: true }],
            "eqeqeq": ["error", "always", { null: "ignore" }],
            "no-param-reassign": "error",
            "no-else-return": ["error", { allowElseIf: false }],
            "object-shorthand": "error",
            "prefer-template": "error",
            "import-x/default": "off",
            "import-x/named": "off",
            "import-x/namespace": "off",
            "import-x/no-named-as-default-member": "off",
            "import-x/no-unresolved": "off",
            "import-x/no-cycle": "error",
            "import-x/no-self-import": "error",
            "import-x/no-useless-path-segments": "error",
            "import-x/no-default-export": "error",
        },
    },
    {
        files: ["src/engine/**/*.ts"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["@/*", "!@/engine", "!@/engine/*"],
                            message: "The engine is pure: import only from src/engine.",
                        },
                        {
                            group: [
                                "express",
                                "drizzle-orm",
                                "drizzle-orm/*",
                                "pg",
                                "bun",
                                "better-auth",
                                "better-auth/*",
                                "node:*",
                            ],
                            message: "The engine has no I/O: no HTTP, storage, auth, or Node APIs.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/**/router/**/*.ts", "src/routes/**/*.ts"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "**/repository/**",
                                "@/db/*",
                                "@/redis/*",
                                "drizzle-orm",
                                "drizzle-orm/*",
                            ],
                            message:
                                "Routers call services; only services touch repositories and storage.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/**/service/**/*.ts"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["express", "express/*", "**/router/**"],
                            message: "Services know nothing about HTTP; routers adapt them.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/**/repository/**/*.ts"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["**/router/**", "**/service/**", "express", "express/*"],
                            message:
                                "Repositories only store data; they never call up into services or routes.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/**/*.ts"],
        ignores: ["src/db/**"],
        rules: {
            "no-restricted-syntax": [
                "error",
                {
                    selector:
                        "CallExpression > MemberExpression.callee[object.name='db'][property.name=/^(select|selectDistinct|selectDistinctOn|insert|update|delete|execute|transaction)$/]",
                    message:
                        "Query PostgreSQL inside withUser, withSystem, or withAdmin (src/db/context.ts); see docs/RLS.md.",
                },
            ],
        },
    },
    {
        files: ["*.config.ts", "neon.ts", "**/*.js"],
        rules: { "import-x/no-default-export": "off" },
    },
    {
        files: ["**/*.js"],
        extends: [tseslint.configs.disableTypeChecked],
    },
    {
        files: ["tests/**/*.ts"],
        rules: {
            "@typescript-eslint/no-unsafe-argument": "off",
            "@typescript-eslint/no-unsafe-assignment": "off",
            "@typescript-eslint/no-unsafe-member-access": "off",
            "max-lines": "off",
        },
    },
    {
        plugins: { perfectionist },
        rules: {
            "perfectionist/sort-imports": [
                "error",
                {
                    type: "line-length",
                    order: "asc",
                    fallbackSort: { type: "alphabetical", order: "asc" },
                    internalPattern: ["^@/.+"],
                    newlinesBetween: 0,
                    groups: [
                        [
                            "type-builtin",
                            "value-builtin",
                            "type-external",
                            "value-external",
                            "type-internal",
                            "value-internal",
                            "type-parent",
                            "type-sibling",
                            "type-index",
                            "value-parent",
                            "value-sibling",
                            "value-index",
                            "value-style",
                            "unknown",
                        ],
                        "side-effect-style",
                    ],
                },
            ],
        },
    },
    {
        plugins: { local: { rules: { "single-line-comments": singleLineComments } } },
        rules: { "local/single-line-comments": "error" },
    },
    prettier,
]);
