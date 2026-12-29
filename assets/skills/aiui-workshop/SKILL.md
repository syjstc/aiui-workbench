---
name: aiui-workshop
description: Use AIUI Workshop MCP for project development, preview, AIX builds, glasses debugging, and local lessons. Read only the official AIUI contracts and Workshop references relevant to the task.
---

# AIUI Workshop

This skill supplements the official `aiui-dev` contracts with Workshop tools.

Use the running service's `tools/list` and prefer its task-specific MCP tools for repeatable work. The bundled Workshop CLI can use the same data directory when MCP is unavailable. Use official AIX CLI or ADB for operations the current Workshop does not cover. The service, runtime, and CLI have separate versions.

## User confirmation

For risky MCP operations, including test package removal, the user must approve the specific target in the MCP client form. Matching an ID or package name alone cannot grant consent. If the request is cancelled or fails, stop. For `confirmation_required`, show the target and consequences and let the user use Workshop or a form-capable client. Never retry automatically or bypass the prompt via CLI, ADB or another channel.

## Develop and verify

- Reuse the current project, workflow, and valid evidence. `aiui_workflow_start` already returns project context. Use `aiui_context_get` when context is missing, and `setup=true` on first connection if supported. Pass the names of Skills already loaded in the client.
- Use the project's `officialSkills` paths and revisions with `aiui_docs_read`. Read matching `aiui-dev` references and the delivery checklist for application work. Use `aiui-debug` for unresolved issues, `aiui-optimize` for AIX size, `aiui-cloud-apis` for the app's `open` module, and `aiui-cloud-integration` for server integration. Follow the official contracts and the project's own instructions.
- Use `aiui_preview_test` for interaction assertions and `aiui_project_build` for checked AIX builds. `aiui_workflow_continue` can combine these and use authorized device stages. Wait only for running jobs. Use `aiui_aix_audit` to inspect an actual package and review candidates before changing assets.
- Prefer `aiui_environment_check`, `aiui_device_deploy`, `aiui_device_launch`, and `aiui_glasses_logs` or `aiui_glasses_screenshot` to assemble device evidence. Inspect the returned recovery instructions and resume the same workflow. Installation, device display, worn behavior, and formal submission require their corresponding evidence and authorization.

## Clean up temporary device tests

Before a benchmark, diagnostic or other special test, record the target glasses and existing installs. Give probes separate, unused identities. On completion, failure or cancellation, save evidence and promptly remove only this run's temporary AIX, APK and files under the user's authorization. Honor standing cleanup instructions. Verify removal on the same glasses and report leftovers. Protect the main build, requested trials, existing apps, saves and other sessions. Follow the [device cleanup checklist](references/verification.md#temporary-device-tests).

## Learn from completed work

For a returned `lessonOpportunity`, check the failed operation and the successful retest. When they establish a reusable fix, summarize it with a short trigger, action, keywords, and verification boundary. Save it through `aiui_local_lessons` with the same project and the returned workflow and diagnostic IDs in `recovery`. For user-confirmed general preferences, use global scope. Keep project-specific lessons scoped, and keep credentials, private source, and raw evidence in their original local locations. Users can review, edit, or delete saved notes in **Connect AI tools → Local lessons**.

## Open only the relevant reference

- [Connection and recovery](references/connection.md) for setup, phone authorization, or wireless and wired debugging. Prefer actual `deviceDiagnostic` and `aiui_connection_guide`. For an unavailable service, check whether Workshop is open or responsive before asking the user to restart or update it.
- [Verification](references/verification.md) for repeatable interaction and device evidence, and [simulated AI](references/simulator-ai.md) for temporary automation handoff.
- [Common issues](references/project-lessons.md) for runtime failures, [asset optimization](references/asset-optimization.md) before choosing substantial media, and [game performance](references/optimization.md) for real-time scenes.
