// Cross-platform `VITE_CAPACITOR=1 vite build` (a relative base for the Capacitor WebView); works on Windows and POSIX.
import { spawnSync } from "node:child_process";

const run = (cmd, args) => spawnSync(cmd, args, { stdio: "inherit", shell: true, env: { ...process.env, VITE_CAPACITOR: "1" } });
for (const [cmd, args] of [["npx", ["tsc", "-b"]], ["npx", ["vite", "build", "--outDir", "dist-native"]]]) {
  const { status } = run(cmd, args);
  if (status !== 0) process.exit(status ?? 1);
}
