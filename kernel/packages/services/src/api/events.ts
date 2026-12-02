type ApiEvent = { type: string; data: unknown };

// The in-process bus behind `GET /events`: whoever has news publishes it, every open stream hears it.
export type EventHub = {
  publish(event: ApiEvent): void;
  subscribe(listener: (event: ApiEvent) => void): () => void;
  listeners(): number;
};

export function createEventHub(): EventHub {
  const listeners = new Set<(event: ApiEvent) => void>();
  return {
    publish(event) {
      for (const listener of [...listeners]) listener(event);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    listeners: () => listeners.size,
  };
}
