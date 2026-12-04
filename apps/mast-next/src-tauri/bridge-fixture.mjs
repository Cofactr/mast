import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const directory = await realpath(await mkdtemp(resolve(tmpdir(), "mast-next-fixture-")));
const binary = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/fixture-bridge/mast-next-dev-bridge");
console.log(`Starting the prebuilt fixture bridge with data in ${directory}`);
const child = spawn(binary, [], { stdio: "inherit", env: { ...process.env, MAST_NEXT_DATA_DIR: directory, MAST_NEXT_RUNTIME_PORT: process.env.MAST_NEXT_RUNTIME_PORT ?? "27656" } });
child.on("error", error => { console.error(`Could not start ${binary}: ${error.message}. Build and copy the debug dev bridge to target/fixture-bridge first.`); process.exitCode = 1; });
child.on("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { child.kill(signal); });
