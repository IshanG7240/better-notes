// Shared by the desktop main process (main.mjs) and the web version (src/webai.ts).
// $ per 1M tokens (input, output). Output includes thinking tokens.
export const PRICES = {
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};

/** One call's usage as the app counts it: cache reads/writes count as input. */
export function costOf(model, raw) {
  const [pi, po] = PRICES[model] ?? PRICES["claude-opus-5-5"];
  const input = (raw?.input_tokens ?? 0) + (raw?.cache_creation_input_tokens ?? 0) + (raw?.cache_read_input_tokens ?? 0);
  const output = raw?.output_tokens ?? 0;
  return { input, output, cost: (input * pi + output * po) / 1e6, model };
}
