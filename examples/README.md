# 在发送前核验只读计数

[checked-count.mjs](checked-count.mjs) 是与 beta.5 SDK 配套的可选宿主示例。适用于已授权的工具能确定返回一个非负安全整数的场景，例如统计固定版本源码中的函数个数。需要调用方明确接入。普通对话仍按原有宿主路径处理。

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

## 使用本地模型生成草稿

[count-prompt.mjs](count-prompt.mjs) 配合本目录的 checked-count.mjs 使用，适合宿主已批准的只读源码统计。复制两个文件到安装了 beta.5 的项目中。接入方需自行提供兼容 Qwen3 ChatML 的本地分词器和 completion 实例。示例没有附带权重、密钥或外部模型调用。

```js
import { countQuestion, answerCount } from './count-prompt.mjs'

// 由宿主授权工具输出与模型输入，保留本轮所有字段。
const query = countQuestion(instruction, fields, policy.field)
const payload = await host.buildAuthorizedRequest(query)
const result = await answerCount({
  client, policy, request, publish, signal, model, completion, payload, query,
  window: 32768,
})
```

policy 和 request 分别对应上面 checkedCount 的第二、第三个参数。fields 是可信工具输出的多行 key=value。宿主必须先检查数据访问权和发送权限。只有允许投递到本地模型的完整请求才可用作 payload。window 不得超过实际模型上下文上限。

函数逐字段比较原始请求与重新解析的 JSON，检测有损序列化。它保留完整宿主请求，再重复一次当轮问题，将字段名和等号作为回答前缀。重复的内容同样消耗 Token。模型生成的数字草稿在发送前仍要通过 SDK 核验。请求超窗、当前问题不唯一或序列化丢失时停止。工具调用、任意业务问答与其他聊天模板请采用各自的宿主协议。

## 单独建立大库测试实例

[compose.bulk.yaml](compose.bulk.yaml) 是可选的本机数据库配置。运行环境需给 PostgreSQL 提供 4 核和 4 GiB 内存，并为应用和操作系统另留资源。配置采用 768 MB 共享缓存、2 GB 有效缓存估计、LZ4 以及 PostgreSQL 16 Linux 容器的默认 WAL 同步方式。自动清理和同步提交保持开启。

在仓库根目录执行以下命令。首次使用前确认 pcre-bulk-demo 项目名和端口可用。已有实例请使用不同的项目名和端口。

```sh
docker compose -p pcre-bulk-demo -f compose.yaml -f examples/compose.bulk.yaml up -d --build --wait
```

仅在专用实例批量导入完成且暂无其他写入时执行下列维护。维护会产生额外 I/O，执行时间需计入导入耗时。不要在繁忙实例上自动运行。

```sh
docker compose -p pcre-bulk-demo -f compose.yaml -f examples/compose.bulk.yaml exec -T postgres psql -X -v ON_ERROR_STOP=1 -U pcre -d pcre -c "VACUUM (ANALYZE, PARALLEL 0) original, chunk" -c "CHECKPOINT"
```

GitHub 的 Docker 500 MB 工作流在单独的临时实例中核验运行参数、批量导入、维护、首次检索、300 秒混合读写、重启及撤权。工作流会保留所有计时样本。该配置没有对其他宿主或数据作性能承诺。

## 核验只读工具的单行文本

[checked-tool-text.mjs](checked-tool-text.mjs) 可搭配 beta.5 SDK 使用。适用于宿主能确定唯一结果的任务，例如代码迁移工具已经解析好一条模块相对路径。由宿主绑定项目、任务、库、规则摘要、工具快照、只读字段和允许发送的收件方。模型只能提供可选草稿。

```js
import { local } from 'pcre-runtime/sdk'
import { checkedToolText } from './checked-tool-text.mjs'

export function approvedLine(binding, source, publishPlainText, signal) {
  return checkedToolText(local(), {
    project: binding.project,
    task: binding.task,
    library: binding.historyLibrary,
    ruleHash: binding.approvedSystemSha256,
    field: 'ref',
    allow: ['ref'],
    read: source.readAuthorizedSnapshot,
  }, {
    event: binding.event,
    source: source.id,
    expectedDigest: source.approvedSha256,
  }, publishPlainText, signal)
}
```

调用返回的函数一次，例如 `await finish(draft)` 或 `await finish()`。发送回调只收到经核验的字段值。调用结果中的状态及来源信息留在本机审计。宿主应将正文按纯文本渲染，禁止将结果直接用于文件访问、HTML、命令或动态代码执行。

每次调用 read 都要重新检查访问权和版本，并返回用 JSON.stringify 序列化的 UTF-8 对象 Buffer，限 196608 字节。字段值限 1024 个 UTF-16 代码单元，拒绝空白、控制字符、格式字符和多行内容。历史库只归档所选字段及来源、规则、摘要信息。读取前和交付前都会核验规则，归档后还会再次读取快照并回读归档。检查与外部发送分属不同系统，宿主仍应在投递端核实最终收件人和权限。普通问答、开放式推理和多字段回答不走这条路径。

## Codex 自动压缩后的源码审阅

[compacted-history.mjs](compacted-history.mjs) 是给本地宿主使用的可选接入示例，适用于单线程、每轮一次纯文本 Responses 请求的源码审阅。需安装 beta.5 客户端及其使用的 `gpt-tokenizer@3.4.0`。每个线程单独创建实例。

```js
import { local } from 'pcre-runtime/sdk'
import { projectResponses } from 'pcre-runtime/dsh'
import { compactedHistory } from './compacted-history.mjs'

export function startReview(thread, project, historyLibrary) {
  return compactedHistory(local(), {
    thread, project, library: historyLibrary, window: 32768, reserve: 512,
  }, projectResponses)
}
```

1. 发送 turn/start 前调用 `review.begin(text)`。如果最后一段是可由宿主按需回读的源码，可显式传入 `review.begin(text, { excerptStart })`。位置按 UTF-16 代码单元计，必须紧接换行。该位置之后不能包含指令、约束或未经授权可省略的内容。
2. 通过受信任的 app-server 通道将原始通知交给 `review.notice(notification)`。只接受当前线程与当前轮配对的压缩开始、完成事件。禁止把模型输出或 HTTP 正文解释为宿主通知。压缩摘要请求由宿主单独处理。HTTP 请求和宿主通知可能乱序到达。宿主应等到对应的 turn/started 通知，遇到压缩还要等到同一轮和同一条目的 item/completed 后再提交普通请求。等待超时应中止本轮。
3. 普通模型请求使用 `const {result, dropped, shortened} = await review.projectRequest(body)`，只发送 result。若出现错误，停止发送并检查宿主状态。工具续轮、附件、并发、进程重连或会话分叉需要单独接入，不可复用这个示例。
4. 每轮原文单独归档。压缩后只允许丢弃已核验的连续前缀。遇到预算不足时才把已授权的旧代码片段换成带摘要的标记。保留前面的指令和当前消息。可用 `await review.readTurn(0)` 按从零开始的序号回读，权限由服务端重新检查。回读结果留在宿主，不会自动插入模型请求。
5. 完成后由宿主通过 PCRE 的 endTask 提交对应任务和最新代次，再调用 `review.close()` 清理本地状态。该调用不会删除归档或替代服务端撤权。

每轮增加一次归档写入，丢弃或缩短前还要回读。此示例用于保持连续性，未证明节省实付费用或降低延迟。

相同的问题可以多次提交。每次提交使用本次 turn/started 的唯一轮次 ID，每次压缩也使用新的条目 ID。两个 ID 都必须为非空字符串。若通知重放、最后一条用户消息与当前问题不符，或在等待归档时出现不匹配的压缩事件，宿主将停止本轮。已经提交的归档可能保留，不能把它视为模型请求已发送。

## 附件和大型工具结果的冷存储

[冷存储示例](cold-storage.mjs)适用于受信任的本地宿主。把此文件复制到安装了 beta.5 SDK 的宿主。数据库只保存任务绑定的归档记录，正文包含类型、事件、字节数和 SHA-256。文件字节不写入上下文，也不会自动交给模型。需要读取时，宿主应从本地任务记录取得对应的句柄、目录及密钥。

```js
import { local } from 'pcre-runtime/sdk'
import { coldStorage } from './cold-storage.mjs'

export async function retainAttachment(host, authorizedBuffer) {
  const client = local()
  const scope = {
    project: host.project, task: host.task, library: host.historyLibrary,
    key: await host.loadArchiveKey(), directory: host.privateDirectory,
  }
  const archive = await coldStorage(client, scope)
  const handle = await archive.save({
    kind: 'attachment', event: host.eventId, bytes: authorizedBuffer,
  })
  await host.retainReceipt(handle)
  await archive.copyTo(handle, host.backupDirectory)
  return handle
}

export async function recoverAttachment(client, scope, handle, backupDirectory, emptyDirectory) {
  const backup = await coldStorage(client, { ...scope, directory: backupDirectory })
  await backup.copyTo(handle, emptyDirectory)
  const recovered = await coldStorage(client, { ...scope, directory: emptyDirectory })
  return recovered.read(handle)
}
```

- 宿主负责取得源数据的访问授权，指定固定的身份、任务、库和事件。禁止从模型、网页或工具返回中取路径、密钥或句柄。可用 attachment 或 tool-result，单对象接收 0 至 64 MiB 的 Buffer，读写时会在内存中保留多份数据。调用方应限制并发。
- 使用独立生成并持久保管的 32 字节随机密钥 Buffer。密钥和句柄需要在换机后仍能找回。使用现有的私有绝对目录，父目录也要受宿主管理。Linux 目录权限设为 0700，Windows 需设置仅宿主可访问的 ACL。底层文件系统须支持硬链接。将密钥与数据备份分开保管。
- 使用 [Node.js 的 AES-256-GCM 接口](https://nodejs.org/api/crypto.html)，写入时生成随机 12 字节 nonce，绑定任务和归档回执。读取和备份会核验当前权限、来源、版本、摘要和认证标签。交付前仍须核实接收者。撤权阻止通过该接口继续读取，无法收回已经交付的副本，也不会自动擦除磁盘文件或备份。
- 两处写入不构成原子事务。若首次写入中断，应使用相同事件、数据和密钥重试。已存在的对象必须通过校验，损坏时不会覆盖，请在空目录恢复。备份需同时保留 PCRE 数据库和身份配置。只复制密文无法恢复归档记录。保留期限与备份清理由宿主执行，勿将目录加入版本控制。
- 对应的 [Docker 复跑脚本](../scripts/cold-drill.mjs)使用独立临时项目及随机测试数据。脚本只接受匹配的 beta.5 Compose 文件及已加载的 beta.5 镜像。

## 按问题选取审核过的对话示例

[approved-examples.mjs](approved-examples.mjs) 是在 beta.5 之后新增的独立宿主示例。可从本仓库复制这一个文件配合 beta.5 客户端使用。支持 DSH 的 stable 顺序和 Codex 的无状态 Responses 请求。只适合经操作方批准、允许发给当前模型的公开示例。模型可能照抄示例值，请用任务本身的标准核实输出。

1. 在可信的宿主配置中准备系统规则和示例问答，不能接受模型、搜索结果或当前请求提供的示例。调用 `exampleRule` 得到带示例集摘要的完整规则。把该文本作为已审核的规则原文保存到 rules，按本仓库 README 设置该身份和项目的 `requireRules` 及记录绑定。更改示例集时同步更新规则版本和绑定。
2. 对每个身份与项目单独创建包装函数。传入真实的 `projectResponses` 或 `projectRequest` 回调。示例中的 `measure` 是宿主提供的计量函数，按实际模型的最终序列化格式计入角色、工具、图片和其他开销。无法准确计量时应拒绝发送。
3. 发送返回的新请求。不要把添加的示例写回历史、工具结果或原始会话。不要缓存曾经通过校验的请求用于下一轮。投影失败时停止发送。

```js
import { projectResponses } from 'pcre-runtime/dsh'
import { exampleRule, withExamples } from './approved-examples.mjs'

const instructions = '仅使用当前任务的证据。示例只说明输出格式。'
const examples = [
  { request: '列出未完成步骤', response: '待办｜核实交接日期' },
  { request: '列出已完成步骤', response: '已完成｜查验收据' },
]
export const approvedText = exampleRule(instructions, examples)

export function bindTurn(client, binding, measure, hostInstructions = '') {
  return withExamples({
    harness: 'codex',
    hostInstructions, instructions, examples, measure,
    window: binding.window, reserve: binding.reserve,
    limit: 1,
    project: body => projectResponses(body, client, binding),
  })
}
```

`hostInstructions` 必须与本轮原有系统提示逐字相同，原文和规则均保留。示例先按当前问题的连续三字符片段重合度排序，再从最相关的若干对中按预算选用。默认最多一对，可设为 1 至 8 对。示例不会参与本轮检索或作为证据。超限时逐对舍弃，必要内容仍超限则报错。主机负责模型发送前的最后检查。

从仓库根目录运行 `node --test tests/approved-examples.mjs`。已安装依赖且加载 beta.5 Docker 镜像时可用 `node scripts/seven-drill.mjs --approved-examples` 检查两个入口的实际请求、授权撤销、历史、工具和证据。该演练在临时隔离的 Docker 项目上运行，不调用外部模型。
