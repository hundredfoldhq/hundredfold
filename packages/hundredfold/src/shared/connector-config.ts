import { logger } from "./logger.js";

const isMapping = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

export const CONNECTOR_TYPES = ["slack", "discord", "whatsapp", "telegram"] as const;

/** When a top-level `connectors.<type>` block is a connector, with the type as its id. */
export const LEGACY_ENABLED: Record<string, (config: Record<string, unknown>) => boolean> = {
  slack: (config) => Boolean(config.appToken && config.botToken),
  discord: (config) => Boolean(config.botToken),
  telegram: (config) => Boolean(config.botToken),
  whatsapp: () => true,
};

/** The settings of the connector with this id, as the gateway would start it: a top-level block first, else an instance. */
export function connectorSettings(connectors: unknown, id: string): { type: string; settings: Record<string, unknown> } | undefined {
  if (!isMapping(connectors)) return undefined;
  const top = Object.hasOwn(LEGACY_ENABLED, id) ? connectors[id] : undefined;
  if (isMapping(top) && LEGACY_ENABLED[id]!(top)) return { type: id, settings: top };
  const instances = Array.isArray(connectors.instances) ? connectors.instances : [];
  const found = instances.find((instance) => isMapping(instance) && instance.id === id && typeof instance.type === "string");
  return found ? { type: found.type as string, settings: found } : undefined;
}

const OPERATOR_ID_FORMS: Record<string, { form: RegExp; is: string }> = {
  telegram: { form: /^[1-9][0-9]{0,19}$/, is: "a Telegram user id, such as 123456789" },
  slack: { form: /^[UW][A-Z0-9]{2,}$/, is: "a Slack member id, such as U012AB3CD" },
  discord: { form: /^[0-9]{5,25}$/, is: "a Discord user id in quotes, such as \"123456789012345678\"" },
  whatsapp: { form: /^[0-9]+@s\.whatsapp\.net$/, is: "a phone number's JID, such as 447700900000@s.whatsapp.net" },
};

/**
 * A connector's `operatorId` as the sender ids are written, or undefined when it is unset or is not one. A number too
 * large to be exact is not one: unquoted in YAML it has already become a different id.
 */
export function operatorIdOf(type: string, value: unknown): string | undefined {
  const written = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof written !== "string") return undefined;
  const id = written.trim();
  return OPERATOR_ID_FORMS[type]?.form.test(id) ? id : undefined;
}

/** What is wrong with one connector's `operatorId`, or nothing. */
function operatorIdProblem(type: unknown, settings: Record<string, unknown>, where: string): string | undefined {
  const value = settings.operatorId;
  if (value === undefined || value === null || value === "" || typeof type !== "string" || !Object.hasOwn(OPERATOR_ID_FORMS, type)) return undefined;
  return operatorIdOf(type, value) ? undefined : `${where}.operatorId is not ${OPERATOR_ID_FORMS[type]!.is}, so no chat counts as the operator's`;
}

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
  const problemsOf = (type: unknown, settings: unknown, where: string) =>
    (isMapping(settings) ? [addressingProblem(type, settings, where), operatorIdProblem(type, settings, where)] : []);
  const top = CONNECTOR_TYPES.flatMap((type) => problemsOf(type, connectors[type], `connectors.${type}`));
  const instances = (Array.isArray(connectors.instances) ? connectors.instances : []).flatMap((instance, index) =>
    problemsOf(isMapping(instance) ? instance.type : undefined, instance, `connectors.instances[${index}]`));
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
