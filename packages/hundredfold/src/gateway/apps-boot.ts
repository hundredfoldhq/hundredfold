import { hostGatewayFor } from "../apps/host/context-gateway.js";
import { appRuntime, startAppRuntime } from "../apps/runtime.js";
import { logger } from "../shared/logger.js";
import type { HundredfoldConfig } from "../shared/types.js";
import type { ApiContext } from "./api.js";

/** Start the apps runtime for this gateway. Not awaited: boot does not wait on compiling apps. */
export function startApps(context: ApiContext, getConfig: () => Pick<HundredfoldConfig, "apps">): void {
  const { started } = startAppRuntime({
    getConfig,
    emit: context.emit,
    hostGateway: hostGatewayFor(context, (appId, message, level) => context.emit("app:notice", { appId, message, level })),
  });
  started.catch((err) => logger.error(`Apps failed to start: ${err instanceof Error ? err.message : err}`));
}

/** Tell each app whose side session the last gateway left behind, with nothing to carry it on, that it failed. */
export function failAbandonedSideSessions(): void {
  appRuntime()?.failAbandonedSideSessions();
}
