// Runs one scene inside its container and prints its result as the last line.
import { createDay } from "./world.mjs";

const name = process.argv[2];
const { default: scene } = await import(`../scenes/${name}.mjs`);
const day = await createDay(name);
let crashed;
try {
  await scene(day);
} catch (error) {
  if (!error.reported) {
    crashed = error.stack ?? String(error);
    console.log(`  FAIL  ${crashed}`);
  }
}
await day.close();
if (crashed)
  day.results.steps.push({ title: "scene setup", ok: false, ms: 0, error: crashed.slice(0, 1500) });
console.log(`PHONE-DAY-RESULT ${JSON.stringify(day.results)}`);
process.exit(0);
