import plugin from "@typescript-eslint/eslint-plugin";
import parser from "@typescript-eslint/parser";
export default [
  {
    files: ["src/**/*.{ts,cts}", "test/**/*.mjs"],
    languageOptions: { parser },
    plugins: { "@typescript-eslint": plugin },
    rules: {
      ...plugin.configs.recommended.rules,
      "no-constant-binary-expression": "error",
      "no-unreachable": "error",
    },
  },
];
