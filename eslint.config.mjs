import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const config = [
  ...nextVitals,
  ...nextTs,
  { ignores: [".next/**", ".next-pkg/**", "dist/**", ".data/**", "node_modules/**", "src/generated/**", "public/sw.js", "next-env.d.ts"] },
  {
    rules: {
      // Never log through console in app code; use the redacting logger.
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  {
    // A plain next/link asks the server for every visible link (see intent-link.tsx).
    files: ["src/**"],
    ignores: ["src/components/ui/intent-link.tsx"],
    rules: { "no-restricted-imports": ["error", { paths: [{ name: "next/link", message: "Use IntentLink from @/components/ui/intent-link (speed)." }] }] },
  },
  { files: ["scripts/**", "prisma/**", "tests/**"], rules: { "no-console": "off" } },
];
export default config;
