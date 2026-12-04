# White-page recovery
- [x] Reproduce preview and production white pages.
- [x] Repair preview API fallback and production vendor initialization cycle.
- [x] Correct remaining frontend type errors without changing quotas or permissions.
- [x] Run relevant tests and verify the preview (17 tests passed; home and storyteller render without crashes).
- [x] Confirm automated checks are clear; leave production unpublished (production fix still requires publication and live verification).

# Selected security findings
- [ ] Protect quota accounting and caller-scoped security helpers in production.
- [ ] Enforce ownership and paid access for private PDF and bundle exports.
- [ ] Authenticate backup, cleanup, integration-status and email operations.
- [ ] Verify existing authoritative order pricing and protect admin self-assignment.
- [ ] Remove personal addresses from trial diagnostics and caller-supplied system messages.
- [ ] Resolve guest-access, external-URL, publishing-review and immediate bundle-revocation changes after contextual approval.
- [ ] Test fixes, deploy only approved active functions, and update only selected finding statuses.
- [ ] Preserve the five contained functions as undeployed; never synchronize their legacy implementation.