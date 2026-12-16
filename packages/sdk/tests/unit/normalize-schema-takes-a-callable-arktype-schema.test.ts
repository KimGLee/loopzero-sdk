import { expect, it } from "vitest";

import { normalizeSchema } from "../../src/schema-normalizer.js";

/*
 * An ArkType schema is a function: `type({ name: "string" })` returns a callable validator that also
 * carries `.toJsonSchema()`. normalizeSchema delegates to that method whatever the schema's typeof.
 */

it("delegates to toJsonSchema() on a callable schema, as ArkType builds them", async () => {
  const jsonSchema = { type: "object", properties: { name: { type: "string" } } };
  const arkTypeSchema = Object.assign((input: unknown) => input, {
    toJsonSchema: () => jsonSchema,
  });

  const out = await normalizeSchema(arkTypeSchema);

  expect(out).toEqual(jsonSchema);
});
