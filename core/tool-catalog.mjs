import { z } from 'zod';
import { TOOL_DEFINITIONS } from './tool-definitions.mjs';
import { hasRiskyActions } from './operation-confirmation.mjs';
import { APP_VERSION } from './version.mjs';

export const DEVICE_TEST_CLEANUP = '性能、诊断等专项测试先记录目标眼镜和安装前清单，临时包用独立身份。结束、失败或取消后先留证，按用户授权及时清理并复查本轮新增的临时包和文件。保留主包、原有应用、存档和在用内容。归属不明或未能清理时列明残留。';

export function instructionsForTools(names, { legacy = false } = {}) {
  const has = name => names.includes(name);
  const lines = ['常规操作优先用当前 tools/list 中的工坊 MCP。复用原项目、任务和有效证据，按工具返回的诊断恢复。'];
  if (has('aiui_context_get')) lines.push(legacy
    ? '缺少项目上下文时调用 aiui_context_get。'
    : '用 aiui_context_get 取项目上下文和专题索引，按项目版本查官方规范。');
  if (has('aiui_skill_read')) lines.push('工坊流程和回退方式见 aiui_skill_read。');
  if (has('aiui_device_deploy') || has('aiui_glasses_install') || has('aiui_workflow_continue')) lines.push(DEVICE_TEST_CLEANUP);
  if (names.some(hasRiskyActions) && !legacy) lines.push('高风险操作须由用户在 MCP 表单中确认。未确认不得执行、重试或绕过。');
  return lines.join(' ');
}
export const MCP_INSTRUCTIONS=instructionsForTools(TOOL_DEFINITIONS.map(([name])=>name));

export function toolCatalog() {
  return {
    schemaVersion: 1, serviceVersion: APP_VERSION, instructions: MCP_INSTRUCTIONS,
    tools: TOOL_DEFINITIONS.map(([name, description, shape]) => ({ name, description, ...(hasRiskyActions(name) ? {annotations:{destructiveHint:true,readOnlyHint:false}} : {}), inputSchema: z.toJSONSchema(z.object(shape), { io: 'input' }) })),
  };
}

// Pre-discovery services can only attest the tools in their capability response.
// Do not advertise the bridge's entire (possibly newer) local tool catalog.
export function legacyToolCatalog(serviceVersion, capabilities) {
  const names = new Set(['aiui_status', ...(capabilities ? ['aiui_capabilities_get'] : [])]);
  for (const capability of capabilities?.capabilities || []) {
    if (capability.tool) names.add(capability.tool);
    for (const name of capability.relatedTools || []) names.add(name);
  }
  const tools = toolCatalog().tools.filter(tool => names.has(tool.name));
  const actions = capabilities?.simulation?.inputs;
  const preview = tools.find(tool => tool.name === 'aiui_preview_action');
  if (preview && Array.isArray(actions)) preview.inputSchema.properties.action.enum = actions;
  // Legacy context schemas do not support setup=true. Keep guidance within the
  // capabilities actually attested by that service, including its parameters.
  const instructions = instructionsForTools(tools.map(tool => tool.name), { legacy: true });
  const context=tools.find(tool=>tool.name==='aiui_context_get');if(context){for(const name of ['setup','existingSkills','lessonQuery','detail'])delete context.inputSchema.properties[name];context.description='读取项目绑定的官方规范、工坊 Skill 和诊断。';}
  const docs=tools.find(tool=>tool.name==='aiui_docs_read');if(docs){delete docs.inputSchema.properties.section;docs.description='按版本分段读取官方文档。';}
  const logs=tools.find(tool=>tool.name==='aiui_glasses_logs');if(logs){for(const name of ['since','pid','tags','buffers','detail'])delete logs.inputSchema.properties[name];logs.description='读取眼镜近期 logcat。';}
  const deploy=tools.find(tool=>tool.name==='aiui_device_deploy');if(deploy){delete deploy.inputSchema.properties.artifactSha256;deploy.description='从项目源码安装到指定眼镜。';}
  const skillRead=tools.find(tool=>tool.name==='aiui_skill_read');
  if(skillRead)skillRead.inputSchema.properties.path.enum=skillRead.inputSchema.properties.path.enum.filter(file=>!['references/asset-optimization.md','references/optimization.md'].includes(file));
  return { schemaVersion: 1, serviceVersion, discovery: 'legacy-capabilities', instructions, tools };
}
