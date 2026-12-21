/**
 * The `hundredfold-app` oxlint plugin: the rules `hundredfold app check` lints an app with. Loaded as an oxlint JS plugin
 * from a configuration `check` writes outside the app; nothing here is bundled or imported by the gateway.
 */
import { RULES } from "./rules.js";

export default {
  meta: { name: "hundredfold-app" },
  rules: RULES,
};
