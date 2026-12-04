// A Next spec must prove the real store. It may not use the mock bridge, the mock extras, the synthetic world or a walkthrough URL.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = new URL("../tests/", import.meta.url).pathname;
const banned = [
  [/from\s+["'][^"']*\/api\/(mock[\w-]*|domain-synthetic|synthetic-projects|fromContract|hydrate)["']/, "imports the mock bridge, the synthetic world or the contract adapter"],
  [/\bextras\b/i, "mentions mock extras"],
  [/\bcreateMockApi\b|\bcreateSyntheticDomain\b|\bgetExtras\b/, "uses the mock bridge or the synthetic world"],
  [/VITE_MAST_API\s*=\s*mock/, "runs the walkthrough"],
  [/[?&](bare|patch|long|scale|loading)=?/, "opens a walkthrough URL"],
];
let failed = 0;
for (const name of readdirSync(dir).filter((f) => /^next-.*\.(spec\.)?ts$/.test(f))) {
  const text = readFileSync(join(dir, name), "utf8");
  for (const [re, why] of banned) {
    if (re.test(text)) {
      console.error(`tests/${name}: ${why}`);
      failed++;
    }
  }
}
if (failed) {
  console.error(`${failed} problem${failed === 1 ? "" : "s"}: Next specs run on the real store only.`);
  process.exit(1);
}
console.log("Next specs use the real store only.");
