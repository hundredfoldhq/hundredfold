import { afterEach, describe, expect, it } from "vitest";
import { sanitizeConfigForApi } from "../../gateway/config-payload.js";
import { calendarConfigProblems, calendarSecretEnvNames } from "../calendar-config.js";
import { buildEngineChildEnv, resetOpencodeAccountKeysForTest, setVoiceKeyEnv, voiceKeyEnvironment } from "../child-env.js";
import { CONFIG_TOP_LEVEL_KEYS, validateConfigShape } from "../config.js";

afterEach(() => resetOpencodeAccountKeysForTest());

const full = {
  enabled: true,
  timeZone: "Europe/London",
  google: { clientId: "id", clientSecret: "shh" },
  maxRunsPerUserPerDay: 30,
  runs: { monthlyUsdPerUser: 10, allowUnpricedModels: true, concurrency: 2, deadlineMin: 15, allowed: { engines: ["claude"], models: [], employees: ["planner"] } },
};

describe("the calendar config block", () => {
  it("takes every key of the data model, and may be absent", () => {
    for (const value of [undefined, null, {}, full]) expect(calendarConfigProblems(value)).toEqual([]);
    expect(CONFIG_TOP_LEVEL_KEYS).toContain("calendar");
  });

  it("names each problem", () => {
    expect(calendarConfigProblems("on")).toEqual(["calendar must be a mapping"]);
    const problems = calendarConfigProblems({
      enabled: "yes", timeZone: "Mars/Olympus", maxRunsPerUserPerDay: 0, google: { clientId: 5, clientSecret: 7 },
      runs: { monthlyUsdPerUser: -1, allowUnpricedModels: "yes", concurrency: 1.5, deadlineMin: "15", allowed: { engines: "claude", models: [""] } },
    });
    expect(problems.map((problem) => problem.split(" ")[0])).toEqual([
      "calendar.enabled", "calendar.timeZone", "calendar.maxRunsPerUserPerDay", "calendar.google.clientSecret", "calendar.google.clientId",
      "calendar.runs.monthlyUsdPerUser", "calendar.runs.allowUnpricedModels", "calendar.runs.concurrency", "calendar.runs.deadlineMin", "calendar.runs.allowed.engines", "calendar.runs.allowed.models",
    ]);
    expect(problems.join(" ")).not.toContain("got 7");
  });

  it("is part of the config's shape check", () => {
    expect(validateConfigShape({ engines: { claude: {} }, calendar: { enabled: 1 } })).toEqual(["calendar.enabled must be a boolean (got 1)"]);
  });
});

describe("the OAuth client secret", () => {
  it("is redacted from the config the API serves", () => {
    expect(sanitizeConfigForApi({ calendar: full }).calendar.google).toEqual({ clientId: "id", clientSecret: "***" });
  });

  it("named as a variable is withheld from child processes and still resolves in the gateway", () => {
    for (const reference of ["${CALENDAR_SECRET}", "$CALENDAR_SECRET"]) {
      expect(calendarSecretEnvNames({ google: { clientSecret: reference } })).toEqual(["CALENDAR_SECRET"]);
    }
    expect(calendarSecretEnvNames({ google: { clientSecret: "literal" } })).toEqual([]);
    expect(calendarSecretEnvNames(undefined)).toEqual([]);
    const env = { CALENDAR_SECRET: "shh", PATH: "/bin" };
    setVoiceKeyEnv(calendarSecretEnvNames({ google: { clientSecret: "${CALENDAR_SECRET}" } }), env);
    expect(buildEngineChildEnv(env)).toEqual({ PATH: "/bin" });
    expect(buildEngineChildEnv({ CALENDAR_SECRET: "again" })).toEqual({});
    expect(voiceKeyEnvironment(env).CALENDAR_SECRET).toBe("shh");
  });
});
