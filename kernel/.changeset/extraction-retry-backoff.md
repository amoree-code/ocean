---
"@amoree-code/ocean": patch
---

Session fact capture no longer retries a failing call forever. A stretch of a Desktop chat is tried three times, an hour, six hours and a day apart, then parked until the chat gets a new message; a sign-in failure pauses every call for half an hour instead of failing each conversation. Each failed call is logged with a reason code (`auth`, `timeout`, `exit`, `no-answer`, `bad-answer`), and the call names `USER`, `LOGNAME` and `HOME` itself so a launchd job is not "Not logged in".
