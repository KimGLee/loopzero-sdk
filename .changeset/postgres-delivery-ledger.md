---
"loopzero-storage-postgres": minor
---

Add `PostgresDeliveryLedger`, a record in PostgreSQL of which inbound deliveries were already handled. It has the shape of `DeliveryLedger` from `loopzero-gateway`, so a trigger or a Raft adapter that shares it answers a sender's retry once across restarts and processes. A claim is one statement on the database clock, so two concurrent claims of a key cannot both win (getloopscale/loopzero-gateways#14).
