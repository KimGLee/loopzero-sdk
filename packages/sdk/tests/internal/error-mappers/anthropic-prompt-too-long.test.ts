import { expect, it } from "vitest";

import { isContextOverflowError } from "../../../src/compaction.js";
import { ConfigurationError } from "../../../src/errors.js";
import { mapAnthropicError } from "../../../src/internal/error-mappers/anthropic.js";

/*
 * Anthropic reports an oversized prompt as an invalid_request_error whose message names the token
 * count and the limit, without the word "context". It is still a context overflow: a caller that
 * checks isContextOverflowError can shorten the conversation and retry.
 */

it("classifies 'prompt is too long: N tokens > M maximum' as context_too_long", () => {
  const err = mapAnthropicError({
    status: 400,
    body: {
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "prompt is too long: 208310 tokens > 200000 maximum",
      },
    },
    headers: new Headers(),
    endpoint: "/v1/messages",
  });

  expect(err).toBeInstanceOf(ConfigurationError);
  expect(err.code).toBe("anthropic_context_too_long");
  expect(isContextOverflowError(err)).toBe(true);
});
