import { brainRead, brainSearch } from "@ocean/brain/brain-service.js";
import type { BrainIndexPort } from "@ocean/core/domain/ports/brain-index-port.js";
import type { EmbedderPort } from "@ocean/core/domain/ports/embedder-port.js";
import { redactKnownSecrets } from "@ocean/core/domain/redaction.js";

// What a spoken turn can look up (v4 track 4.1): one search of the owner's memory, run by Ocean
// itself, so the model process still has no tools. The owner is asking, so every project's records
// are searched, not only one project's. Read-only and short: the passage that matched for each
// hit, and the start of the best few records.

const HITS_MAX = 5;
const READ_MAX = 3;
const READ_BYTES = 1500;
const LOOKUP_TIMEOUT_MS = 8000;

// The records as plain lines, "" when nothing matched, null when memory could not be read.
export type MemoryLookup = (query: string) => Promise<string | null>;

export function memoryLookup(ports: {
  indexPort: BrainIndexPort;
  embedder?: () => Promise<EmbedderPort | null>;
  root?: string;
  timeoutMs?: number;
}): MemoryLookup {
  const { indexPort } = ports;
  const at = ports.root ? { root: ports.root } : {};

  const find = async (query: string): Promise<string> => {
    const { results } = await brainSearch({
      ...at,
      query,
      limit: HITS_MAX,
      indexPort,
      embedder: ports.embedder ? await ports.embedder() : null,
    });
    const records = await Promise.all(
      results.map(async (hit, index) => {
        const lines = [
          `## ${hit.title} (${hit.type}${hit.updated ? `, updated ${hit.updated}` : ""}${hit.supersededBy ? ", replaced by a newer record" : ""})`,
          `Matched: ${hit.snippet || hit.summary}`,
        ];
        if (index < READ_MAX) {
          // A hit whose file is gone since the index was built keeps its matched passage.
          const record = await brainRead({
            ...at,
            idOrPath: hit.path,
            maxBytes: READ_BYTES,
            indexPort,
          }).catch(() => null);
          if (record?.body.trim()) lines.push(record.body.trim());
        }
        return lines.join("\n");
      }),
    );
    return redactKnownSecrets(records.join("\n\n"));
  };

  return async (query) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(
        () => resolve(null),
        ports.timeoutMs ?? LOOKUP_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([find(query).catch(() => null), late]);
    } finally {
      clearTimeout(timer);
    }
  };
}
