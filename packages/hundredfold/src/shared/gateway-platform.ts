/** The platform the gateway runs on: a module of its own, so a test can say which without telling the rest of the process. */
export function gatewayPlatform(): NodeJS.Platform {
  return process.platform;
}
