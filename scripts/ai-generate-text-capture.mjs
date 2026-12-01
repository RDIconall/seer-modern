/**
 * Stand-in for the `ai` package entry that product code imports.
 * `Output` is the real export from ai@7.0.31 (dist/index.js). `generateText`
 * records the system string and the resolved response format — the JSON
 * schema `Output.object` builds — then returns an empty object so the caller
 * can finish without a provider request.
 */
import { Output } from "../node_modules/ai/dist/index.js";

export { Output };

/** @type {{ system: string, responseFormat?: { type?: string, schema?: unknown } }[]} */
export const captured = [];
globalThis.__seerPromptCapture = captured;

export async function generateText(options) {
  let responseFormat;
  try {
    if (options.output?.responseFormat) {
      responseFormat = await options.output.responseFormat;
    }
  } catch (error) {
    captured.push({
      system: typeof options.system === "string" ? options.system : "",
      responseFormat: undefined,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  captured.push({
    system: typeof options.system === "string" ? options.system : "",
    responseFormat,
  });
  return {
    output: { records: [], summary: "", matters: [], themes: [] },
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      outputTokenDetails: { reasoningTokens: 0 },
      inputTokenDetails: { cacheReadTokens: 0 },
    },
    providerMetadata: {},
  };
}
