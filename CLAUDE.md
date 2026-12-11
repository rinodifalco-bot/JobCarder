# JobCarder notes for Claude

- Monorepo: `server/` (Fastify + pg, plain SQL migrations in `server/migrations/`, numbered, never edit an applied one) and `web/` (React + Vite).
- Read `docs/SYNC.md` before touching sync. Its six rules are the product's main promise; keep `server/test/sync.test.ts` covering them.
- Tests need PostgreSQL (`TEST_DATABASE_BASE`); each test file creates and drops its own database.
- Self-hosted on the customer's own Linux server via `docker-compose.yml`. Don't add managed-cloud dependencies.
- Two companies (`lanlink`, `goconnect`) with their own job number prefixes and branding. Accounting is Omnibooks (not linked yet); keep `accounting_*` fields for it.
