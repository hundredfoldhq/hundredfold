import { loadConfig } from "../shared/config.js";
import { GATEWAY_INFO_FILE } from "../shared/paths.js";
import { gatewayBaseUrl, readGatewayInfo } from "../gateway/gateway-info.js";

export function internalGatewayConnection(): { baseUrl: string; token?: string } {
  const info = readGatewayInfo(GATEWAY_INFO_FILE);
  let fallbackHost: string | undefined;
  let fallbackPort = 7777; // footgun: ok the pre-existing fallback for a home whose config.yaml records no port, moved verbatim from callbacks.ts
  try {
    const config = loadConfig();
    fallbackHost = config.gateway?.host;
    fallbackPort = config.gateway?.port || 7777; // footgun: ok same pre-existing fallback, used when config.yaml omits the port
  } catch {
    // Use gateway.json/defaults if config is unavailable.
  }
  const port = info?.port ?? fallbackPort;
  return {
    baseUrl: gatewayBaseUrl({ port, host: info?.host }, fallbackHost),
    token: info?.token,
  };
}

/** `deliveryId` names the claimed delivery when the send is the gateway making it (see `gateway/own-delivery.ts`). */
export function internalGatewayHeaders(gateway: { token?: string }, deliveryId?: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(gateway.token ? { authorization: `Bearer ${gateway.token}` } : {}),
    ...(deliveryId ? { "x-hundredfold-delivery": deliveryId } : {}),
  };
}
