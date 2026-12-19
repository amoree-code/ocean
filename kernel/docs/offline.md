# Working offline

One switch keeps Ocean on your computer. **Settings > AI > Work offline** in the Ocean app, or
**Work offline** in the Ocean Home settings tab in Obsidian (the two share it). For one
command, set `OCEAN_OFFLINE=1`.

While it is on, nothing leaves this machine through Ocean:

| Stays | Stops |
|---|---|
| The queue, approvals, tasks, memory, projects, search | A model on another machine (DeepSeek, OpenRouter): the call is refused before any request, with a message that says why |
| A model that runs here (an `http://localhost` or `127.0.0.1` endpoint, such as Ollama) | The daily brief's feed fetches: every source reads as unreachable and nothing is requested |
| Local voice (speech to text and back, once the packs are downloaded) | URL checks in memory hygiene: the result is "unknown", never "missing" |

It does not touch what other programs do. A Claude or Codex session you start still talks to its
own servers, and a connector you call (Composio) still goes online: Ocean cannot stop another
program's network use.

The setting is `network.offline` in `bridge/state/companion/settings.json`. Only a real `true`
turns it on, and the service reads it on every call, so a change applies at once, with no restart.
