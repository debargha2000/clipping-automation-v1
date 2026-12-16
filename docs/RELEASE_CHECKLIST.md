# ClipSmith Manual Release Checklist

Before bumping a release tag or setting `CLIPSMITH_SOCIAL_PRIVACY_LOCK=0`:

1. **Automated Gates**
   - Confirm `npm run lint`, `npm run build`, `npm test`, `npm run test:ui`, and `npm run audit` pass cleanly.
   - Confirm `npm run test:e2e` passes on a host with FFmpeg, `.venv` faster-whisper, and speech synthesis.
2. **Environment & Security Check**
   - Verify `.env` contains `PORT=3001`, `CLIPSMITH_SOCIAL_ENABLED=1`, and no secrets committed in git (`git check-ignore .env data`).
   - Verify `%LOCALAPPDATA%\ClipSmith\social-vault.key` (or `CLIPSMITH_SOCIAL_KEY`) is backed up separately from DB snapshots.
3. **Controlled Private Smoke Publish**
   - Connect test/creator accounts on `/social` and inspect quota source labels (`Configured safety cap` vs live IG quota).
   - Process 1 authorized test clip and queue it in `PublishMatrixPanel` with `CLIPSMITH_SOCIAL_PRIVACY_LOCK=1` (`unlisted` / `UNPUBLISHED` / `SELF_ONLY`).
   - Confirm `PublishQueue` shows `published`, audit trail records `init` → `upload` → `verify`, and S3/R2 staged clip cleanup ran cleanly.
   - Edit a scheduled clip's caption or mark it `rejected` and confirm the scheduler pauses it with `APPROVAL_STALE` rather than publishing stale edits.
4. **Diagnostics & Unlock**
   - Download `/api/jobs/<id>/diagnostics` and verify no OAuth tokens or signed URL signatures appear in the bundle.
   - Set `CLIPSMITH_SOCIAL_PRIVACY_LOCK=0` only after confirming platform app approvals (YouTube audit, Meta App Review, TikTok `video.publish` audit).
