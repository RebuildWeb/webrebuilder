# Data Model

Current state is stored in memory + workspace files (`manifest.json`, `reports/*.json`, `audit-log.jsonl`). Planned relational entities for persistent storage:

- `Capture(id, root_url, status, requester_id, created_at, completed_at)`
- `Page(id, capture_id, url, canonical_url, status_code, sha256, local_path)`
- `Asset(id, capture_id, url, mime_type, size_bytes, sha256, origin_status)`
- `Detection(id, capture_id, name, category, confidence, status, evidence_json)`
- `Job(id, capture_id, phase, attempts, error, updated_at)`
- `ApiKey(id, key_hash, owner_id, created_at, revoked_at)`
- `VerificationToken(id, domain, requester_id, token_hash, expires_at, verified_at, method)`
- `AuditLogEntry(id, timestamp, requester_id, domain, action, status, reason)`
