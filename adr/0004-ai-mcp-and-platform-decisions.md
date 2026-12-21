# 0004 · AI opt-in, read-only MCP first, Android first

- Status: accepted · 2026-12-20

## Decisions
1. **AI is opt-in per org.** Ask Nazar and AI triage are off until an org admin enables them. Onboarding and the DPA describe exactly what is sent to the model provider.
2. **MCP server launches read-only.** Write tools (resolve, assign, create ticket, pause rollout) come later behind an extra OAuth scope and an explicit confirmation step.
3. **Android before iOS** for native SDKs, because of the Indian market share. The React Native package ships for both platforms from the start, since it wraps the same core.

## Consequences
- AI features need an org setting, an audit-log entry when it is turned on, and a per-org monthly cost cap.
- The MCP tool list in the implementation plan marks write tools as later.
- iOS native SDK work starts after the Android SDK passes its exit criteria.
