import type { HundredfoldConfig } from "./config-types.js";
import { opencodeAccountKeyEnvironment } from "./child-env.js";
import { declaredOpencodeAccounts, opencodeAccountByProvider } from "./opencode-accounts-config.js";
import { storedKey, type GoKeyDeps } from "./opencode-go-key.js";
import { OPENROUTER_PROVIDER } from "./openrouter-usage.js";

/**
 * Which providers the OpenRouter usage endpoints can speak for, and the key that asks them.
 *
 * An alias account (`base: openrouter`) signs in with the key its variable holds, which the gateway took from
 * its environment (child-env.ts). The built-in provider signs in with what opencode stored for it (the same
 * credential store the OpenCode Go reading uses), else the `OPENROUTER_API_KEY` opencode itself falls back on.
 * The secret is returned to the one caller that puts it in a request header, and goes nowhere else.
 */

/** Whether `provider` is OpenRouter itself or an account cloning it. */
export function isOpenrouterProvider(config: Pick<HundredfoldConfig, "engines">, provider: string): boolean {
  if (provider === OPENROUTER_PROVIDER) return true;
  return opencodeAccountByProvider(config, provider)?.base === OPENROUTER_PROVIDER;
}

/** Every declared account's provider the usage endpoints cover. */
export function declaredOpenrouterProviders(config: Pick<HundredfoldConfig, "engines">): string[] {
  return declaredOpencodeAccounts(config).map((account) => account.provider).filter((provider) => isOpenrouterProvider(config, provider));
}

/** An alias account's key: the one its variable holds in the gateway's environment, and nothing when that is unset. */
function aliasKey(keyEnv: string | undefined, env: GoKeyDeps["env"]): string | undefined {
  const key = keyEnv === undefined ? undefined : (env ?? opencodeAccountKeyEnvironment())[keyEnv]?.trim();
  return key ? key : undefined;
}

/** The built-in provider's key: what opencode stored for it, else `OPENROUTER_API_KEY`. */
function builtInKey(provider: string, processEnv: NodeJS.ProcessEnv | undefined): string | undefined {
  return storedKey(provider, processEnv) ?? ((processEnv ?? process.env).OPENROUTER_API_KEY?.trim() || undefined);
}

/** The key that signs `provider` in to OpenRouter, or undefined when none can be found. */
export function openrouterKeyFor(config: Pick<HundredfoldConfig, "engines">, provider: string, deps: GoKeyDeps = {}): string | undefined {
  const account = opencodeAccountByProvider(config, provider);
  return account?.base === undefined ? builtInKey(provider, deps.processEnv) : aliasKey(account.keyEnv, deps.env);
}
