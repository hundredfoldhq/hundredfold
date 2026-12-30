import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAppLinks } from "../../shared/app-links-config.js";
import { validateConfigShape } from "../../shared/config.js";
import { createGatewayRequestHandler } from "../request-handler.js";

const AASA = "/.well-known/apple-app-site-association";
const ASSETLINKS = "/.well-known/assetlinks.json";
const FINGERPRINT = Array.from({ length: 32 }, () => "AB").join(":");
const APP_ID = "ABCDE12345.run.hundredfold.shell";
const PACKAGE = "run.hundredfold.shell";

let appLinks: unknown;
let server: http.Server;
let base: string;
const webDir = fs.mkdtempSync(path.join(os.tmpdir(), "app-links-web-"));
const serveStatus = vi.fn(() => false);
const remoteHandle = vi.fn(() => false as const);

beforeAll(async () => {
  fs.writeFileSync(path.join(webDir, "index.html"), "<!doctype html><title>dashboard</title>");
  server = http.createServer(createGatewayRequestHandler({
    authRequired: () => true,
    gatewayAuthToken: "test-token",
    home: webDir,
    apiContext: { getConfig: () => ({ gateway: { appLinks } }) } as never,
    webDir,
    remoteMcp: { handle: remoteHandle, serveStatus } as never,
  }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  fs.rmSync(webDir, { recursive: true, force: true });
});
beforeEach(() => {
  appLinks = undefined;
});

const get = (url: string, method = "GET") => fetch(`${base}${url}`, { method, redirect: "manual" });

describe("the app association files", () => {
  it("answers a JSON 404, not the dashboard, while nothing is configured", async () => {
    for (const unset of [undefined, {}, { ios: [], android: [] }]) {
      appLinks = unset;
      for (const url of [AASA, ASSETLINKS]) {
        const res = await get(url);
        expect(res.status).toBe(404);
        expect(res.headers.get("content-type")).toBe("application/json");
        expect(await res.json()).toEqual({ error: "Not found" });
      }
    }
  });

  it("names the iPhone apps and the pages they take, without sign-in", async () => {
    appLinks = { ios: [APP_ID] };
    const res = await get(`${AASA}?ignored=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({
      applinks: { details: [{ appIDs: [APP_ID], components: [{ "/": "/chat/*" }, { "/": "/apps/*" }, { "/": "/todos/*" }] }] },
    });
    expect((await get(ASSETLINKS)).status).toBe(404);
  });

  it("states one link permission per Android package", async () => {
    appLinks = { android: [{ package: PACKAGE, sha256: [FINGERPRINT.toLowerCase()] }, { package: PACKAGE, sha256: [FINGERPRINT] }] };
    const res = await get(ASSETLINKS);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: PACKAGE, sha256_cert_fingerprints: [FINGERPRINT] },
    }]);
    expect((await get(AASA)).status).toBe(404);
  });

  it("answers HEAD with the headers alone, and reads the config at each request", async () => {
    expect((await get(AASA, "HEAD")).status).toBe(404);
    appLinks = { ios: [APP_ID] };
    const res = await get(AASA, "HEAD");
    expect(res.status).toBe(200);
    expect(Number(res.headers.get("content-length"))).toBeGreaterThan(0);
    expect(await res.text()).toBe("");
  });

  it("leaves other methods and other paths behind the sign-in gate and the order before it", async () => {
    appLinks = { ios: [APP_ID] };
    expect((await get("/api/config")).status).toBe(401);
    remoteHandle.mockClear();
    const posted = await get(AASA, "POST");
    expect(posted.status).not.toBe(404);
    expect(await posted.text()).toContain("dashboard");
    expect(remoteHandle).toHaveBeenCalled();
    expect(await (await get("/todos/abc")).text()).toContain("dashboard");
  });
});

describe("gateway.appLinks problems", () => {
  it("name the key, keep the good entries and never fail the config", () => {
    const value = {
      ios: [APP_ID, "run.hundredfold.shell", 7],
      android: [
        { package: PACKAGE, sha256: [FINGERPRINT, "AA:BB"] },
        { package: "nodots", sha256: [FINGERPRINT] },
        { package: "com.example.app" },
        "x",
      ],
    };
    const parsed = parseAppLinks(value);
    expect(parsed.ios).toEqual([APP_ID]);
    expect(parsed.android).toEqual([{ package: PACKAGE, sha256: [FINGERPRINT] }]);
    expect(parsed.problems.map((problem) => problem.split(" ")[0])).toEqual([
      "gateway.appLinks.ios[1]",
      "gateway.appLinks.ios[2]",
      "gateway.appLinks.android[0].sha256[1]",
      "gateway.appLinks.android[1].package",
      "gateway.appLinks.android[2].sha256",
      "gateway.appLinks.android[3]",
    ]);
    expect(validateConfigShape({ gateway: { appLinks: value }, engines: { claude: {} } })).toEqual([]);
    expect(parseAppLinks("yes").problems).toEqual(["gateway.appLinks must be a mapping"]);
    expect(parseAppLinks({ ios: APP_ID }).problems).toEqual(["gateway.appLinks.ios must be a list"]);
  });
});
