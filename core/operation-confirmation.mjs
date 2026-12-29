// Decide from the actual action. A matching identifier protects against typos,
// but is never treated as a response from the person using the MCP client.
const risks = new Map([
  ['aiui_glasses_aiui_uninstall', a => ['卸载 AIUI 开发版', [a.serial, a.agentId], '将从这副眼镜移除开发包，本地进度可能丢失。']],
  ['aiui_glasses_app_action', a => {
    const target = [a.serial, a.packageName];
    if (a.action === 'uninstall') return ['卸载 Android 应用', target, '将移除应用及其本地数据，包括未同步的存档。'];
    if (a.action === 'clear') return ['清空应用数据', target, '将删除本地存档、设置和登录状态，无法撤销。'];
    if (a.action === 'stop') return ['强制停止应用', target, '当前操作会中断，未保存的进度可能丢失。'];
  }],
  ['aiui_glasses_install', a => ['安装 APK', [a.serial, ...a.files], a.replace === false ? '将向眼镜安装第三方软件。' : '将安装第三方软件，可能覆盖已有版本。']],
  ['aiui_glasses_control', a => a.action === 'reboot' && ['重启眼镜', [a.serial], '所有应用、投屏和录制都会中断。']],
  ['aiui_adb_wireless_enable', a => ['开启无线 ADB', [a.serial], '将在眼镜上开启网络调试，请确认当前网络可信。']],
  ['aiui_adb_saved', a => a.action === 'forget' && ['移除无线连接记录', [a.recordId], '工坊将不再自动重连这条记录。']],
  ['aiui_adb_reset', a => a.revokeAuthorization
    ? ['清空无线记录并撤销调试授权', [a.serial], '将断开工坊记住的无线连接，并撤销这副眼镜对所有电脑的 ADB 授权，需要重新授权。']
    : ['重置无线连接', ['本机工坊'], '将清空全部无线记录并断开已记住的无线连接。']],
  ['aiui_adb_restart', () => ['重启 ADB 服务', ['本机所有 ADB 连接'], '其他工具的调试、安装或录制也可能中断。']],
  ['aiui_jobs_delete', a => ['删除任务记录', a.jobIds, '将永久删除所选已结束任务及其日志。']],
  ['aiui_service_log_clear', () => ['清空服务日志', ['本机工坊'], '已有服务日志将被删除，无法撤销。']],
  ['aiui_preview_logs_clear', a => ['清空预览日志', [a.sessionId], '本次预览的应用日志和 SDK 调用记录将被删除。']],
  ['aiui_local_lessons', a => a.action === 'forget' && ['删除本机经验', [a.projectId || '全局', a.lessonId], '删除后无法恢复该条经验。']],
  ['aiui_platform_bind', a => ['关联官方智能体', [a.projectId, a.agentId], '后续上传将使用此官方身份。']],
  ['aiui_platform_create', a => ['创建官方智能体', [a.projectId, a.agentName], '将在当前官方账号创建云端草稿并绑定本地项目。']],
  ['aiui_platform_upload', a => ['上传应用和源码', [a.projectId, a.agentId, a.version || '当前构建'], 'AIX 和源码 ZIP 将发送至官方平台，可能覆盖云端草稿。本次不会提审。']],
  ['aiui_platform_review_prepare', a => ['保存云端提审草稿', [a.projectId, ...[a.iconFile, ...(a.previewFiles || [])].filter(Boolean)], '将向官方平台上传所选素材并更新提审资料。本次不会提审。']],
]);

export const hasRiskyActions = name => risks.has(name);

export function operationPrompt(name, args) {
  const risk = risks.get(name)?.(args);
  if (!risk) return null;
  const [action, targets, effect] = risk;
  // Do not let untrusted labels add lines or reverse the displayed identifiers.
  const list = targets.map(value => {
    if (typeof value !== 'string' || !value.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) throw Error('操作目标缺失或含不可显示字符，未执行。');
    return JSON.stringify(value);
  }).join('、');
  if (!list || list.length > 3000) throw Error('请分批指定可核对的操作目标，未执行。');
  return { action, message: `AIUI 工坊请求${action}。\n目标为 ${list}\n${effect}\n是否允许本次操作？` };
}

export async function confirmOperation(server, prompt, { signal, requestId }) {
  const blocked = (reason, guidance) => ({
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({
      status:reason, executed:false, operation:prompt.action, message:prompt.message, guidance,
    }) }],
  });
  if (!server.getClientCapabilities()?.elicitation?.form) {
    return blocked('confirmation_required', '当前 AI 客户端不支持 MCP 表单确认，未执行。请向用户展示目标和影响，由用户在工坊操作或改用支持表单的客户端。禁止改用其他通道绕过确认。');
  }
  const allow = '仅允许本次';
  try {
    signal.throwIfAborted();
    const reply = await server.elicitInput({
      mode:'form', message:prompt.message,
      requestedSchema:{ type:'object', properties:{
        decision:{ type:'string', title:'请选择', enum:['取消',allow] },
      }, required:['decision'] },
    }, { signal, relatedRequestId:requestId, timeout:45000 });
    if (!signal.aborted && reply.action === 'accept' && reply.content?.decision === allow) return null;
    return blocked('cancelled', '用户未同意，操作已取消。不要重试或改用其他通道。');
  } catch {
    return blocked('confirmation_failed', '确认超时、中断或响应无效，未执行。请勿自动重试。');
  }
}
