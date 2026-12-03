# Code review checklist

Used by the AI reviewer (`.github/workflows/claude-review.yml`, `/code-review` in Claude Code) and
by human reviewers. Items are ordered by severity. A PR that breaks any **Security** item is blocked.

## Security (blocking)
- [ ] **Tenant isolation:** every read/write of user data is scoped by `user_id` from the JWT
      (`req.user.id`) or from a connection resolved via a *verified* token/subscription. No user id from body/query.
- [ ] **SQL injection:** all SQL is parameterized (`$n`). No template-string interpolation of input into SQL.
- [ ] **Token encryption:** provider tokens / app passwords are stored only through `encrypt()` in
      `*_encrypted` columns; never in `metadata`, logs, traces, error messages or API responses.
- [ ] **Webhook authenticity:** Slack HMAC (raw body, 5-min timestamp window, timing-safe compare),
      Graph `clientState`, Google channel token are checked *before* any DB write or enqueue.
- [ ] **Capture tokens** (Siri/Android) are looked up by SHA-256 hash; revoked on disconnect.
- [ ] **OAuth state** is signed + short-lived and binds user + signal; callback never trusts other params.
- [ ] **Debug routes** stay behind `config.debugRoutes` (off in production).
- [ ] No secrets committed (`.env`, keys, tokens in fixtures).

## Correctness
- [ ] Ingestion is idempotent: `external_event_id` is stable for the same provider event, so retries and duplicate webhooks don't create duplicate rows.
- [ ] `normalize()` stays pure and returns `null` for non-capturable payloads (with a test).
- [ ] Provider calls go through `providerFetch`/`getAccessToken` (token refresh) and handle 404/410.
- [ ] Errors use `AppError` + `parse()`; the response shape `{ error: { code, message, requestId } }` is preserved.
- [ ] Schema changes are new migration files; existing migrations are untouched.
- [ ] Shared contract changes live in `packages/shared/src/schemas.ts`.

## Debuggability
- [ ] New pipeline paths emit `trace()` events (especially rejections and skips).
- [ ] New failure modes produce a message a developer can act on (what failed and how to fix it).
- [ ] Logs carry context (`reqId`, `userId`, `signal`, `jobId`) and never log secrets.

## Tests
- [ ] `npm run typecheck && npm test` pass.
- [ ] New connector logic has normalizer tests; new endpoints have an API test incl. auth failure.
