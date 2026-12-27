# 在发送前核验只读计数

[checked-count.mjs](checked-count.mjs) 是与 beta.3 SDK 配套的可选宿主示例。适用于已授权的工具能确定返回一个非负安全整数的场景，例如统计固定版本源码中的函数个数。需要调用方明确接入。普通对话仍按原有宿主路径处理。

把示例复制进安装了 pcre-runtime 的 Node.js 项目。宿主从可信的任务绑定、已审批规则以及只读工具快照中取得下列参数。模型只提供可选的文本草稿。

```js
import { local } from 'pcre-runtime/sdk'
import { checkedCount } from './checked-count.mjs'

export function prepareReply(binding, source, sendText, signal) {
  return checkedCount(local(), {
    project: binding.project,
    task: binding.task,
    library: binding.historyLibrary,
    field: binding.approvedField,
    allow: binding.allowedFields,
    ruleHash: binding.approvedSystemSha256,
    read: source.readAuthorizedSnapshot,
  }, {
    event: binding.event,
    source: source.id,
    expectedDigest: source.approvedSha256,
  }, sendText, signal)
}
```

对同一轮只调用一次返回的函数。可用 `await finish(draftTextDeltas)` 消费纯文本增量，也可用 `await finish()` 直接返回经校验的工具计数。调用方在完成前不能提前发送模型草稿。返回对象中的 evidence 和 draftStatus 留在本机审计。发送失败后由宿主先核实送达状态。

- readAuthorizedSnapshot 必须按身份、任务及来源授权，返回 JSON.stringify 生成的 UTF-8 Buffer。文件路径、允许字段、规则摘要和来源摘要必须来自可信配置。
- 规则通过服务端绑定。未配置、已换版或撤销权限时，调用应失败。数据来源缺失、摘要不符、格式异常、归档回读失败或草稿超过 256 个 UTF-16 代码单元时也会停止发送。
- 流式写回只接受文本片段。工具参数由宿主另行处理。不得将被拒绝的草稿作为回退答案。

在源码目录使用 `npm test` 可验证流式拦截、授权变化、终止、异常增量和重复提交等行为。
