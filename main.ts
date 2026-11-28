// main.ts -- the program the harness runs: node /bot/main.ts.
//
// It reads every case from /input/cases.json (or $MAKEFUN_INPUT_DIR), answers
// each case's input with solve.js's run(), and writes the answers, one per
// case in order, to /output/answers.json (or $MAKEFUN_OUTPUT_DIR).
//
// Written in plain JavaScript syntax (no type annotations) so the file
// runs under Node's type stripping, and using only dynamic import() so it
// loads the same under either module detection. The V8 flag is set before
// solve.js is imported, the way the house baseline does it.

async function main() {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const v8 = await import("node:v8");
  v8.setFlagsFromString("--no-incremental-marking");
  const solver = await import("./solve.js");
  const inputDir = process.env.MAKEFUN_INPUT_DIR || "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  const parsed = JSON.parse(
    fs.readFileSync(path.join(inputDir, "cases.json"), "utf8")
  );
  // The contract is a JSON array of {"id", "input"}; tolerate a wrapper
  // object carrying the array under "cases" without changing behavior
  // on spec-conformant input.
  const cases = Array.isArray(parsed) ? parsed : parsed.cases;
  const answers = new Array(cases.length);
  for (let i = 0; i < cases.length; i++) {
    answers[i] = solver.run(cases[i].input);
  }
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, "answers.json"), JSON.stringify(answers));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
