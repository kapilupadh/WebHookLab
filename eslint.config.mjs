import tseslint from "typescript-eslint";

export default [
  { ignores: ["**/dist/**", "coverage/**", ".npm-cache/**", "data/**"] },
  ...tseslint.configs.recommended,
];
