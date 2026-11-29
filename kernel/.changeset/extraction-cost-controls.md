---
"@amoree-code/ocean": patch
---

Desktop session capture runs at most once an hour, waits for 2,000 characters of new text before reading a chat that is only quiet (a closed chat is read whatever its size), and logs the tokens each extraction call reports so `ocean sessions cost` shows real spend instead of an estimate.

`ocean cost` reports what Claude use cost at API list price over the last N days — by day, hour, client, project, model, session or kind — from local transcripts, the extraction log and the Desktop app's plan meter, and flags spike days, costly sessions, capture spend while you are away and failure runs.
