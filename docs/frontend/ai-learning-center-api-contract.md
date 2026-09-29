# AI Learning Center — Frontend ↔ Backend Contract (NOT IMPLEMENTED)

Base: Backend Core `/api/v2`. Auth: `Authorization: Bearer <Supabase JWT>`. Guard: `@Roles(ADMIN, SUPER_ADMIN)` server-side (UI route uses `PermissionGuard adminOnly`; navigation visibility grants nothing).
Types: `src/api/aiLearning.api.ts`. Every endpoint is flagged `implemented: false`; the client throws `EndpointNotConnectedError` without calling the network. Flip the flag when the backend ships.

| Method | Path | Request | Response |
|---|---|---|---|
| GET | /admin/ai-learning/overview | – | `LearningOverview` |
| GET | /admin/ai-learning/reviews | `?status=pending\|approved\|flagged` | `IllustrationReviewItem[]` |
| POST | /admin/ai-learning/reviews/:id/decision | `ReviewDecision` | 204 |
| GET | /admin/ai-learning/corrections | `?status=proposed\|approved` | `Correction[]` |
| POST | /admin/ai-learning/corrections | `CorrectionInput` | `Correction` (status `proposed`) |
| POST | /admin/ai-learning/corrections/:id/approve | – | `Correction` (status `approved`) |
| GET | /admin/ai-learning/dataset | – | `DatasetExample[]` |

Backend responsibilities: persistence, audit logging (`ai_audit_logs`), dataset eligibility/consent/retention, never auto-including customer content. Errors: `{ success:false, code, message }`.
Model training: no endpoints; UI is "Coming later" only.
