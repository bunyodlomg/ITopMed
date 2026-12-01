import { checkCatalogs } from "./lib/i18n-check";
import { checkKeyUsage } from "./lib/i18n-usage";
// Catalogs complete and consistent, and every key the code uses exists (a missing one shows its raw path on screen).
const problems = [...checkCatalogs(), ...checkKeyUsage()];
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("i18n: all 4 catalogs complete, every key used in the code exists.");
