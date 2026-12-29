// How config.yaml is read, by the loader and by everything that writes the file back. One schema, because a save compares
// what was loaded with what the file says: two readings of the same text would look like an edit.

import jsYaml from "js-yaml";

const TIMESTAMP = "tag:yaml.org,2002:timestamp";
const BINARY = "tag:yaml.org,2002:binary";

const asText = (tag: string): jsYaml.Type => new jsYaml.Type(tag, { kind: "scalar", construct: (source: string | null) => source ?? "" });

/**
 * YAML's default types, except that dates and binaries are read as the text that is written. No setting is either, and
 * neither survives the trip through JSON that a save makes: `anthropic-version: 2023-06-01` would come back as another value.
 */
const CONFIG_SCHEMA = jsYaml.DEFAULT_SCHEMA.extend({
  // Nothing is taken for a date by its looks; one that is tagged as a date is its text.
  implicit: [new jsYaml.Type(TIMESTAMP, { kind: "scalar", resolve: () => false })],
  explicit: [asText(TIMESTAMP), asText(BINARY)],
});

/** `source` as the gateway reads it. Throws js-yaml's `YAMLException` when it does not parse. */
export const parseConfigYaml = (source: string): unknown => jsYaml.load(source, { schema: CONFIG_SCHEMA });
