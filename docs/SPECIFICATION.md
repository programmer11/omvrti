# Omvrti MVP: Specification

Original document: [original/omvrti-Spec.pdf](original/omvrti-Spec.pdf). The requirements below are
quoted from it, followed by a **traceability table** showing where each one is implemented and its status.

## Objective

> Build an MVP that automatically captures information from eight different enterprise and personal
> productivity signals in near real time and consolidates it into a centralized database. The solution
> should be accessible both through an independent mobile application and directly within existing
> enterprise platforms such as Glean and Microsoft Teams.

## Requirements

| ID | Requirement (from spec) |
|---|---|
| R1 | **Phase 1 – Mobile App:** a simple mobile application supporting up to 100 users, allowing them to register, log in and connect or disconnect information signals. |
| R2 | **Eight Information Signals** in four categories: Messaging (Slack, Microsoft Teams), Email (Outlook, Apple Mail), Phone/Voice (Apple Siri, Google Android), Calendar (Google Calendar, Outlook Calendar). |
| R3 | **Data Capture:** automatically capture authorized information from connected signals in near real time and store it in a centralized database. Display connection status and captured information. |
| R4 | **Phase 2 – Enterprise Integration:** demonstrate how the same functionality can be accessed directly within Glean and Microsoft Teams without a separate mobile app. |
| R5 | **Architecture and Database:** independently select the stack, architecture and database; explain why, and what alternatives were considered. |
| R6 | **Code Reusability:** simple, modular, scalable architecture; maximize reuse of common code and services across both phases. |
| R7 | **AI-Native Development:** leverage AI tools for research, design, coding and code review; explain the tools, review process and approach. |
| R8 | **Deliverables:** working MVP, source code in GitHub, a simple architecture diagram, database design and a live demonstration. |

## Scope decision

**Only Phase 1 is in scope now** (stakeholder decision, 2026-12-02). R4 is addressed at the
architecture level only. See [DECISIONS_AND_LIMITATIONS.md](DECISIONS_AND_LIMITATIONS.md).

## Traceability

| ID | Status | Where it is implemented / documented |
|---|---|---|
| R1 | ✅ Done | Register/login: `apps/api/src/auth/`, `apps/mobile/src/screens/AuthScreen.tsx`. Connect/disconnect: `apps/api/src/routes/connections.ts`, `SignalHubScreen.tsx`. **100-user target load-tested: passed at 100 and 200 users** with no lost, duplicated or leaked data ([LOAD_TEST.md](LOAD_TEST.md)). |
| R2 | ✅ Built · ⚠️ live providers not yet verified | All 8 connectors in `apps/api/src/connectors/` (Slack, Microsoft ×3, Google, Apple Mail, Siri, Android). Demo mode/simulator works for all 8 today. Real Slack/Microsoft/Google need credentials + public URL; untested against live providers. |
| R3 | ✅ Done | Webhooks (`routes/webhooks.ts`), IMAP IDLE, voice capture endpoint → queue → `ingestion/pipeline.ts` → `captured_signals`. Status badges in the Signal Hub; captured items in the live Feed (polls every 4s). |
| R4 | ⏸ Deferred (Phase 2) | Headless API + `packages/shared` contracts allow a Teams tab / Glean action as a thin client. Design: [DESIGN.md § Phase 2](DESIGN.md#phase-2-reuse-designed-not-built). |
| R5 | ✅ Done | [DESIGN.md](DESIGN.md): stack, alternatives, architecture, database design. |
| R6 | ✅ Done | npm-workspaces monorepo; all logic in `apps/api`; types/schemas/catalog/API client in `packages/shared`, used by API and app. |
| R7 | ✅ Done | [AI_DEVELOPMENT.md](AI_DEVELOPMENT.md), [`CLAUDE.md`](../CLAUDE.md), [REVIEW_CHECKLIST.md](REVIEW_CHECKLIST.md), CI + Claude PR review workflows. |
| R8 | ✅ Done | Working MVP ✅ · GitHub ✅ (`programmer11/omvrti`, private) · architecture diagram + DB design ✅ ([DESIGN.md](DESIGN.md)) · demo video ✅ ([demo/omvrti-demo.mp4](demo/omvrti-demo.mp4)) · live demo script ([DEMO.md](DEMO.md)). |
