import { loadInstances, ensureDefaultInstance } from "./instances.js";
import { PRODUCT_NAME } from "../shared/brand.js";
import { isHomeGatewayRunning } from "../gateway/home-gateway.js";

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

export async function runList(): Promise<void> {
  ensureDefaultInstance();
  const instances = loadInstances();

  if (instances.length === 0) {
    console.log("No instances found. Run \"hundredfold setup\" to create the default instance.");
    return;
  }

  console.log(`\n${PRODUCT_NAME} Instances\n`);
  console.log(`  ${"Name".padEnd(16)} ${"Port".padEnd(8)} ${"Status".padEnd(12)} Home`);
  console.log(`  ${"─".repeat(16)} ${"─".repeat(8)} ${"─".repeat(12)} ${"─".repeat(30)}`);

  for (const inst of instances) {
    const status = isHomeGatewayRunning(inst.home) ? "running" : "stopped";

    const statusColor = status === "running" ? GREEN : RED;
    const homeDisplay = inst.home.replace(process.env.HOME || process.env.USERPROFILE || "", "~");
    console.log(
      `  ${inst.name.padEnd(16)} ${String(inst.port).padEnd(8)} ${statusColor}${status.padEnd(12)}${RESET} ${DIM}${homeDisplay}${RESET}`
    );
  }
  console.log("");
}
