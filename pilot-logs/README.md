# Pilot logs

One file per pilot day, `YYYY-MM-DD.jsonl`, in Lagos time. The VPS writes yesterday's file every night (`sharecut export-logs`). Each line is one event, in the order it happened.

- The log is append-only. The database refuses to change or delete an event, and the export refuses to replace a line it has already written.
- Promoters and devices appear only as salted hashes. The salt stays on the server.

Empty until the pilot starts.
