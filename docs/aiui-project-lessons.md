# AIUI 经验复用

选择图片、图集和音频规格时查 [素材优化](../assets/skills/aiui-workshop/references/asset-optimization.md)。设计实时游戏场景或排查启动、绘制、声音与输入卡顿时查 [游戏性能](../assets/skills/aiui-workshop/references/optimization.md)。输入、生命周期、入口、服务及验收问题查 [常见问题](../assets/skills/aiui-workshop/references/project-lessons.md)。这些参考也可用 `aiui_skill_read` 按需读取。API 和交付要求以项目绑定的官方规范为准。

工坊同步官方 Skill 目录，首次配置或打开项目上下文时补齐已同步的 Skill。后续同步会为已配置的用户和项目补齐新增 Skill。专题正文按任务读取。例如包体审计选 `aiui-optimize`、故障诊断选 `aiui-debug`、应用内 `open` 接口选 `aiui-cloud-apis`、服务端集成选 `aiui-cloud-integration`。从 `officialSkills` 取路径和版本，用 `aiui_docs_read` 读取。项目优先用绑定版本；该版本缺少专题时目录会标出可用的官方快照版本。

在「连接 AI 工具 → 本机经验」查看、新增、修订或删除已保存的经验。全局经验可在本机相关任务中复用。项目经验按项目切换，只在归属项目里查找和匹配。界面标注记录来源、验证依据及更新时间，记录保存在工坊的本机用户数据目录。

同一制作任务的失败阶段重新验证通过后，工坊可返回 `lessonOpportunity`。连接的 AI 根据失败和复测证据提炼触发条件、做法、关键词与验证范围，通过 `aiui_local_lessons` 关联同项目的工作流和诊断。用户确认的一般偏好可以保存为全局经验。新任务按需求匹配最多两条短提示，完整依据按需查询。私人项目资料和原始实测数据留在本机，随工坊分发的 Skill 提供通用方法。

相关参考见 [镜腿离散输入规范](rokid-discrete-input.md) 和 [模拟与真机验证](../assets/skills/aiui-workshop/references/verification.md)。
