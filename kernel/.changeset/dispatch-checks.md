---
"@amoree-code/ocean": minor
---

Dispatch runs the project's `verify` commands on the agent's change inside a macOS sandbox (no network but localhost, an empty HOME, no private files). The results go to the reviewer and the approval preview, and a change whose checks failed or did not run cannot be approved. A refused verify command now fails `tasks verify` instead of being skipped.
