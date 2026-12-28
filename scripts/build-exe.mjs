// Builds dist-exe/huddle.exe, which runs without Node, and with --zip the release zip.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { inject } from "postject";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const out = "dist-exe";
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
// The program never reads import.meta.url: SELF in repo.ts does not need it there.
await build({ entryPoints: ["src/cli.ts"], outfile: `${out}/huddle.cjs`, bundle: true, minify: true, platform: "node", target: "node24", format: "cjs", logOverride: { "empty-import-meta": "silent" } });
writeFileSync(`${out}/sea.json`, JSON.stringify({ main: `${out}/huddle.cjs`, output: `${out}/huddle.blob`, disableExperimentalSEAWarning: true }));
execFileSync(process.execPath, ["--experimental-sea-config", `${out}/sea.json`], { stdio: "inherit" });
copyFileSync(process.execPath, `${out}/huddle.exe`);
await inject(`${out}/huddle.exe`, "NODE_SEA_BLOB", readFileSync(`${out}/huddle.blob`), { sentinelFuse: "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2" });
if (process.argv.includes("--zip")) {
  const zip = `${out}/huddle-${version}-windows-x86_64.zip`;
  execFileSync("powershell", ["-NoProfile", "-Command", `Compress-Archive -LiteralPath ${out}/huddle.exe -DestinationPath ${zip} -Force`], { stdio: "inherit" });
  console.log(zip);
}
