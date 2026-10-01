# Najmah AI Story Platform – Agent Rules

- Stack: React 18 + TS strict + Vite, Tailwind/shadcn (`src/components/ui/`), TanStack Query, React Router lazy routes, RHF + Zod — keep one consistent frontend stack.
- Locales: en, de, fr, it, es only (Arabic removed from UI; legacy Arabic TTS/PDF rendering kept for old content); all strings via `t('key')`.
- Imports use `@/` alias, no barrel exports — keeps bundles small and paths stable.
- Protected routes use `ProtectedRoute` + `PermissionGuard`; feedback via `sonner`, route-level error boundaries.
- Story engine follows `docs/CHILDRENS_LITERATURE_KNOWLEDGE_BASE.md`: 4-act, `sel_outcome` required, quality ≥18/25, max two regenerations — single canonical authoring spec.
- Canonical NestJS API is `https://najmah-api.nextnext-gen.com/api/v2`; Backend Core has no migrations — Lovable Drizzle history is the only DB migration source.
- Never delete applied migrations; UUID PKs, indexed FKs, RLS on every table via `has_role` — safe schema evolution.
- Tests: Vitest for hooks/utils, Playwright for critical flows, rollback-only SQL scenarios in `supabase/tests/`.
- Backend/edge-function rules live in `supabase/AGENTS.md`.
