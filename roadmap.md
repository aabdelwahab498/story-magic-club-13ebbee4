# White-page recovery
- [x] Reproduce preview and production white pages.
- [x] Repair preview API fallback and production vendor initialization cycle.
- [x] Correct remaining frontend type errors without changing quotas or permissions.
- [x] Run relevant tests and verify the preview (17 tests passed; home and storyteller render without crashes).
- [x] Confirm automated checks are clear; leave production unpublished (production fix still requires publication and live verification).

# Selected security findings
- [x] Protect quota accounting and caller-scoped security helpers in production.
- [x] Enforce ownership and paid access for private PDF and bundle exports.
- [x] Authenticate backup, cleanup and integration-status operations; disable synthetic billing diagnostics.
- [ ] Protect welcome-email recipients without breaking confirmation-required signup (awaiting workflow approval).
- [x] Verify existing authoritative order pricing and protect admin self-assignment.
- [x] Remove personal addresses from trial diagnostics and caller-supplied system messages.
- [ ] Resolve guest-access, external-URL, publishing-review and immediate bundle-revocation changes (awaiting contextual approval).
- [x] Run focused tests and verify public-page/anonymous-denial behavior; isolated test account creation was declined.
- [ ] Publish the frontend download-count change (awaiting explicit publish approval).
- [ ] Complete signed-in production acceptance checks (test-account access declined).
- [ ] Establish durable containment exclusion: automatic deployment reactivated four legacy endpoints; live deletion was restored, but retained legacy source can be synchronized again (deployment exclusion/source-retirement approval required).
- [x] Mark 24 verified selected findings fixed; keep 13 unresolved findings active, including unpublished download-count behavior.
- [ ] Verify final containment after all edits; durable automatic-deployment exclusion remains unavailable without source-retirement approval.