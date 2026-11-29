// What a Claude model call costs at API list price (T-340), per million tokens. A subscription
// is not billed this way; the figure is how heavy the use is, in one comparable unit. Prices
// change: update the table and PRICES_AS_OF together, from the provider's price page.

export const PRICES_AS_OF = "2026-11-29";

export type Price = {
  input: number;
  output: number;
  cacheRead: number;
  // A cache write costs 1.25x input for the 5-minute cache and 2x for the 1-hour one.
  cacheWrite5m: number;
  cacheWrite1h: number;
};

const price = (input: number, output: number, cacheRead: number): Price => ({
  input,
  output,
  cacheRead,
  cacheWrite5m: input * 1.25,
  cacheWrite1h: input * 2,
});

// Most specific first: the first prefix a model id starts with wins. A bare alias
// ("sonnet", as the extraction log records it) means the current model of that line.
const TABLE: Array<[prefix: string, price: Price]> = [
  ["claude-fable-5-2", price(8, 40, 0.2)],
  ["claude-mythos-5-2", price(8, 40, 0.2)],
  ["claude-fable-5-1", price(10, 50, 0.25)],
  ["claude-mythos-5-1", price(10, 50, 0.25)],
  ["claude-fable", price(10, 50, 1)],
  ["claude-mythos", price(10, 50, 1)],
  ["claude-opus-5-5", price(4, 20, 0.2)],
  ["claude-opus-5", price(5, 25, 0.5)],
  ["claude-opus-4-8", price(5, 25, 0.5)],
  ["claude-opus-4-7", price(5, 25, 0.5)],
  ["claude-opus-4-6", price(5, 25, 0.5)],
  ["claude-opus-4-5", price(5, 25, 0.5)],
  ["claude-opus", price(15, 75, 1.5)],
  ["claude-sonnet-5-5", price(2, 10, 0.1)],
  ["claude-sonnet-5", price(2, 10, 0.2)],
  ["claude-sonnet", price(3, 15, 0.3)],
  ["claude-haiku-5-5", price(0.1, 0.5, 0.01)],
  ["claude-haiku-4-5", price(1, 5, 0.1)],
  ["claude-haiku", price(0.8, 4, 0.08)],
  ["fable", price(8, 40, 0.2)],
  ["opus", price(4, 20, 0.2)],
  ["sonnet", price(2, 10, 0.1)],
  ["haiku", price(0.1, 0.5, 0.01)],
];

// The price for a model id, or null for one the table does not know (counted, not priced).
export function priceFor(model: string): Price | null {
  const id = model.toLowerCase();
  for (const [prefix, entry] of TABLE) if (id.startsWith(prefix)) return entry;
  return null;
}

export type Usage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
};

export function costOf(usage: Usage, rate: Price): number {
  return (
    (usage.input * rate.input +
      usage.output * rate.output +
      usage.cacheRead * rate.cacheRead +
      usage.cacheWrite5m * rate.cacheWrite5m +
      usage.cacheWrite1h * rate.cacheWrite1h) /
    1_000_000
  );
}
