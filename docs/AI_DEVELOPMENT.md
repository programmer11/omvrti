# AI-native development: how this MVP was built

This records the tools used, where humans made decisions, the code review process, and
what AI review actually caught, with each finding linked to its fix and regression test.

## Tools and what each was used for

| Stage | Tool | Used for |
|---|---|---|
| Research and design | Claude (chat) | Initial architecture/stack proposal (`OmvrtiDesign.pdf`): stack trade-offs, schema, ingestion strategy per signal |
| Spec → implementation plan | Claude Code | Read both PDFs; asked the human the decisions it couldn't infer; mapped Graph/Google/Slack webhook semantics, OAuth scopes and subscription lifetimes |
| Code generation | Claude Code | Monorepo, API, 8 connectors, ingestion pipeline, debug tooling, Expo app, tests, docs |
| Verification loop | Claude Code + `tsc`, `vitest`, `expo export`, curl | Ran type checks, tests and live API smoke tests after every step, and fixed failures before moving on |
| Code review | Claude Code `/code-review` (high effort) | Full-codebase review against [REVIEW_CHECKLIST.md](REVIEW_CHECKLIST.md); see findings below |
| Continuous review | GitHub Actions: [`ci.yml`](../.github/workflows/ci.yml) + [`claude-review.yml`](../.github/workflows/claude-review.yml) | Every PR: typecheck + tests on real Postgres + web bundle; Claude reviews the diff against the checklist |
| Agent onboarding | [`CLAUDE.md`](../CLAUDE.md) | Commands, non-negotiable rules, how to add a signal, debugging, so any AI agent (or new dev) works safely in the repo |

## Human decisions (AI asked, human chose)

Before writing code, Claude Code asked about the four decisions it could not infer from the spec.
Each is recorded with its consequences in [DECISIONS_AND_LIMITATIONS.md](DECISIONS_AND_LIMITATIONS.md):

| Question | Decision |
|---|---|
| Scope | Phase 1 only (mobile + shared backend) |
| Database | Local PostgreSQL |
| Integrations | Real connectors + simulator/demo mode |
| Auth | Built-in email/password (bcrypt + JWT) |
| Test target | Expo web in the browser |

The human also stopped a push to the course organization's repo and chose a separate private repo.

## Development approach

1. **Contracts first:** the signal catalog + zod schemas in `packages/shared`, so the API and app share types.
2. **Pure core, thin edges:** each connector's `normalize()` is a pure function with a `sample()`
   fixture. Unit tests and the simulator use the same fixtures, so the whole pipeline works with no credentials.
3. **Debuggability built in from the start:** request ids, structured errors, an ingestion trace table,
   `/debug` dashboard, `npm run doctor`, app Debug tab.
4. **Verify every step:** nothing was called done until `typecheck`, `test`, and (for mobile) a web bundle passed.

## Bugs caught by automated checks while generating code

| Caught by | Problem | Fix |
|---|---|---|
| API test + structured error body | Postgres `42P08`: one `$1` used as both varchar and text in `register` | Separate parameter; error handler now labels Postgres errors `DATABASE_ERROR` with the SQLSTATE |
| Seed script run | ESM/CJS mismatch: `@omvrti/shared` loaded as CommonJS under tsx, named exports missing | `"type": "module"` on the shared package |
| Self-review of trace ordering | `queued` trace could be written after `stored` (race) | Trace before adding the job to the queue |
| `tsc` | zod helper inferred input type instead of output type | `parse<S extends ZodTypeAny>(): z.output<S>` |

## `/code-review` findings (high effort, full codebase)

10 findings were reported. 9 were fixed, and each fix has a regression test where it can be tested.

| # | Severity | Finding | Fix | Test |
|---|---|---|---|---|
| 1 | **Critical** | Parent repo's Python `.gitignore` rule `lib/` silently dropped `apps/api/src/lib/` from git, so a fresh clone could not build | `!lib/` in `omvrti/.gitignore`, re-committed and re-pushed | CI on clean checkout |
| 2 | High | **OAuth login CSRF:** the state JWT bound the user but not the browser, so a victim completing an attacker's link would attach the victim's mailbox to the attacker | Callback now shows a confirmation page naming both accounts; pending links are single-use and expire after 10 minutes | `OAuth confirmation links are single-use / expire` |
| 3 | High | Apple Mail disconnect race: `close` handler resurrected the IMAP watcher (with the stored password) after disconnect; reconnect with a new password was ignored | Track intentionally closed clients; `onConnected` replaces the existing watcher | manual (needs IMAP) |
| 4 | High | Connections in `error` were never retried by the renewal scheduler, so one transient Graph 5xx stopped Teams capture permanently | Scheduler always retries `error` connections; success clears the error | manual (needs Graph) |
| 5 | Medium | Reconnecting over a live connection orphaned its Graph/Google subscription or IMAP watcher | `teardownExisting()` before every reconnect (after credential verification for Apple Mail) | covered by connect/disconnect tests |
| 6 | Medium | Feed pagination skipped rows sharing a timestamp | Keyset cursor on `(occurred_at, id)`; `nextBeforeId` added to the shared contract | `feed pagination does not skip rows…` |
| 7 | Medium | Voice `normalize()` generated a random id, so it was impure and retries double-inserted | Id assigned once at capture time; `normalize()` is pure | `voice normalize() is pure` |
| 8 | Medium | Missing `NODE_ENV` defaulted to development, giving a public JWT secret, a dev encryption key and open `/debug` | Missing `NODE_ENV` now means production (refuses to start without secrets); `/debug` serves direct localhost requests only unless `DEBUG_ROUTES=true` | `debug routes refuse tunnelled/remote requests` + boot check |
| 9 | Medium | SQL error/trace logs included params, leaking bcrypt hashes and encrypted tokens | `redactParams()` masks `v1:…` and `$2a$…` values | `SQL param logging redacts…` |
| 10 | n/a | "CI workflows under `omvrti/.github` won't run" | Not applicable: the published repo's root *is* `omvrti/` | - |

Also fixed (reported just below the cap): the Slack rejection response now uses the standard
error shape, and the login-throttle map is pruned.

**Lesson:** the most severe bug (#1) was invisible to every local check, because the files existed
on disk. Only a review of what was actually committed found it. That is why CI now runs on a clean checkout.

## Code review process (ongoing)

1. Write the change (often with Claude Code, guided by `CLAUDE.md`).
2. Locally: `npm run typecheck && npm test`; optionally `/code-review` in Claude Code before pushing.
3. Open a PR. **CI** runs typecheck, tests on Postgres 16 and the mobile web bundle on a clean checkout.
4. **Claude PR review** (`claude-review.yml`) checks the diff against `REVIEW_CHECKLIST.md`
   (security first: tenant isolation, SQL parameterization, token encryption, webhook verification)
   and posts inline comments plus a verdict. It requires the `ANTHROPIC_API_KEY` repo secret and is skipped without it.
5. A human reads the AI review, resolves or dismisses each comment, and merges. Security checklist items block the merge.
