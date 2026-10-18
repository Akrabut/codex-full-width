import { accessSync } from "node:fs";

export const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const ASAR_PATH = "/Applications/ChatGPT.app/Contents/Resources/app.asar";

export function requireMacOS(command) {
  if (process.platform !== "darwin") {
    throw new Error(`${command} requires macOS. Run npm test for the portable unit suite.`);
  }
}

export function requirePaths(command, paths) {
  const missing = paths.filter((file) => {
    try { accessSync(file); return false; }
    catch { return true; }
  });
  if (missing.length) {
    throw new Error(`${command} prerequisites are missing:\n${missing.join("\n")}\nNo installed-app coverage was run.`);
  }
}
