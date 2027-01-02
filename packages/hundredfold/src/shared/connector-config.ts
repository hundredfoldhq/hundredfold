import { logger } from "./logger.js";

const isMapping = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** What is wrong with one connector's `addressEmployees`, or nothing. */
function addressingProblem(type: unknown, settings: Record<string, unknown>, where: string): string | undefined {
  const value = settings.addressEmployees;
  if (value === undefined || value === null || value === false) return undefined;
  if (type !== "telegram") return `${where}.addressEmployees has no effect: only a Telegram connector can address employees`;
  return value === true ? undefined : `${where}.addressEmployees must be true or false, so it is off`;
}

/** Connector settings that do not do what they say. None of them fails the config. */
export function connectorProblems(connectors: unknown): string[] {
  if (!isMapping(connectors)) return [];
  const top = ["slack", "discord", "whatsapp", "telegram"].map((type) => {
    const settings = connectors[type];
    return isMapping(settings) ? addressingProblem(type, settings, `connectors.${type}`) : undefined;
  });
  const instances = (Array.isArray(connectors.instances) ? connectors.instances : []).map((instance, index) =>
    isMapping(instance) ? addressingProblem(instance.type, instance, `connectors.instances[${index}]`) : undefined);
  return [...top, ...instances].filter((problem): problem is string => problem !== undefined);
}

let lastWarned = "";

/** Say which connector settings are ignored, once per set of them. */
export function warnAboutConnectorProblems(connectors: unknown): void {
  const problems = connectorProblems(connectors);
  const key = problems.join("\n");
  if (key === lastWarned) return;
  lastWarned = key;
  for (const problem of problems) logger.warn(`config ${problem}`);
}
