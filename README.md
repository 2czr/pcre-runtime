# PCRE Runtime

PCRE 是面向 Codex 和 DSH 的本机上下文管理服务。规则、当前对话、历史、工具、知识索引、工作区和管理控制共用一套授权与审计机制。服务使用 PostgreSQL 16，提供 Web 控制台、HTTP API、Node.js SDK、CLI 和 MCP 入口。

当前预发布版本为 `2.0.0-beta.8`。本包不含业务记录、账号、模型权重或供应商密钥。默认运行无需调用外部模型。

beta.8 对超过 1,024 个分片的命名字段请求，最多暂存 4 组候选位置，最长 30 秒。每次请求仍由数据库核对可见版本，重新读取授权原文，再检查限制和冲突。核验时会保留带有互补限制的原文。约束识别覆盖紧随字段声明的明确短句，复杂长文仍需核对来源。

## 免 Git 安装

使用 Linux amd64 容器的 Docker 用户可直接[下载 Docker 完整安装包](https://github.com/2czr/pcre-runtime/releases/download/v2.0.0-beta.8/pcre-runtime-2.0.0-beta.8-full-amd64.zip)。先核对 [安装包的 SHA-256](https://github.com/2czr/pcre-runtime/releases/download/v2.0.0-beta.8/pcre-runtime-2.0.0-beta.8-full-amd64.zip.sha256)，解压到一个可写的空目录，再从该目录打开终端。首次安装需要联网拉取 PostgreSQL 16 镜像。

- Windows PowerShell 执行 `./install.cmd`。
- Linux 执行 `sh install.sh`。

默认访问 http://127.0.0.1:43872/ 。首次运行前可用 PCRE_HOST_PORT 指定空闲端口，设为 0 则由 Docker 自动选择。安装器使用独立的 Compose 项目，保留解压目录和其中的 `.env` 文件可以再次启动同一实例。目录中附有停服、访问凭据和自测说明。

完整包同时提供 beta.8 镜像、已校验的客户端 tgz、锁定依赖和宿主示例。Docker 服务无需本机 Node.js。需要接入宿主时，可在完整包解压目录运行 `npm ci --ignore-scripts --no-audit --no-fund`，再用 `node scripts/seven-drill.mjs --approved-examples` 分别验证 DSH 和 Codex。首次安装依赖需要网络或本地缓存。演练使用独立的临时项目。

**从旧版切换时**，请保留旧目录、数据卷和配置，在空目录和空闲端口验证新版本。不要直接覆盖旧安装器。详见[安装和回退](installer/README.md)。

beta.8 包含七分区联动验收、按身份绑定的策略文件和数据库启动等待。Docker 引擎重启时，API 遇到数据库未就绪或连接超时会等待并重试约 90 秒。认证失败直接报错。旧版安装目录不会自动更新。

## 从 Git 源码安装 Docker 版

需要 Docker 和 Docker Compose v2 或更高版本。推荐在空目录安装。首次构建需要联网获取镜像和已锁定的 npm 依赖。

```sh
git clone --branch main --depth 1 https://github.com/2czr/pcre-runtime.git
cd pcre-runtime
docker compose up -d --build --wait
docker compose exec -T api node modules/cli/dist/index.js accept
```

打开 [本机控制台](http://127.0.0.1:43872/)。验收命令写入测试记录，检查读回、检索、上下文注入和撤权，成功返回 `revoked` 为 true。服务状态可用 `docker compose ps` 查看。secret 与 init 是一次性任务，完成后正常退出。数据库没有发布主机端口。

[下载发布文件](https://github.com/2czr/pcre-runtime/releases/tag/v2.0.0-beta.8)也可以获得安装包。安装目录的 `compose.yaml` 读取 `PCRE_HOST_PORT`，默认使用 43872。多个实例需使用不同端口和 Compose 项目名。

### 访问权限与持久化

第一次启动时自动生成数据库密码、两个业务身份及单独的管理员密钥。容器日志不会输出这些密钥。以下命令分别在本机终端显示对应身份的凭据。请只把业务身份交给对应宿主。控制台管理密钥仅供管理员本人使用。

```sh
docker compose exec -T api node docker/identity.mjs control
docker compose exec -T api node docker/identity.mjs codex
docker compose exec -T api node docker/identity.mjs dsh
```

宿主还需设置 `PCRE_URL`，默认值是 `http://127.0.0.1:43872`。SDK 只接受本机回环地址。保管好终端输出，避免将密钥写入 Git、日志或提示词。

`docker compose down` 会停服并保留卷。重新启动可用 `docker compose up -d --wait`。不要使用 `down -v` 清空持久卷。升级和恢复前请一致地备份 pgdata、state 和 owner 三个卷，妥善保护包含凭据的副本。旧版数据库应在独立的新环境验证恢复。不要直接挂载旧版数据目录。

## Node.js 与 MCP

需要 Node.js 22.14 或更高版本。[npm 预发布版](https://www.npmjs.com/package/pcre-runtime/v/2.0.0-beta.8)使用 beta 标签。下面的命令固定安装与本页 Docker 镜像配套的客户端。客户端连接已启动的服务。

```sh
npm install --ignore-scripts pcre-runtime@2.0.0-beta.8 --registry=https://registry.npmjs.org/
npx --no-install pcre-cli --help
```

想让 npm 安装的 63 个运行依赖与 beta.8 Docker 镜像保持一致，请从本仓库的 [clients/beta8](clients/beta8/) 下载 `package.json` 和 `package-lock.json`，放到同一个空目录。在该目录执行以下命令。`npm ci` 会重建当前目录的 `node_modules`，请勿在已有项目里执行。

```sh
npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/
npx --no-install pcre-cli --help
```

加载对应的 Docker 镜像后，可在同一目录运行 `node node_modules/pcre-runtime/scripts/seven-drill.mjs --approved-examples` 检查七大分区联动。普通的 `npm install` 固定了 PCRE 版本，间接依赖仍可能随时间更新。

要跟随预发布更新，可用 `pcre-runtime@beta`。也可以从 GitHub 直接安装同一份压缩包。

```sh
npm install --ignore-scripts https://github.com/2czr/pcre-runtime/releases/download/v2.0.0-beta.8/pcre-runtime-2.0.0-beta.8.tgz
npx --no-install pcre-cli --help
```

在设置了业务身份环境变量的宿主中，使用 `pcre-mcp` 启动标准输入输出适配器。Node.js 业务调用示例如下。

```js
import { local, orderCount } from 'pcre-runtime'
const client = local()
const view = await client.call({ op: 'libraries', project: 'local' })
console.log(view)
console.log(orderCount('items=3\nfiles=2', 'items'))
```

`orderCount` 仅用于宿主已明确选择字段的只读计数工具，会保留所有字段。`verifiedCount` 由宿主提供授权读取函数、任务、规则摘要和字段白名单。输入文件必须是 JSON.stringify 生成的 UTF-8 原始字节。SDK 校验原文、归档回执及任务权限，区分首次命中、草稿纠正与未提供草稿。类型定义见 [count.d.ts](modules/sdk/dist/count.d.ts)。

如需在回答发送前校验工具计数，可参考[宿主接入示例](examples/README.md)。示例缓冲文本草稿，仅将通过规则、来源和归档回读检查的数字发给客户端。需由宿主显式接入。

对于经过授权的纯文本源码审阅，可按[压缩后继续会话的说明](examples/README.md#codex-自动压缩后的源码审阅)接入。该示例会将每轮原文归档，并在宿主裁剪前后校验可见的连续历史。

附件和大型工具结果可选用[宿主冷存储](examples/README.md#附件和大型工具结果的冷存储)。文件由宿主加密存放，读取前核验 PCRE 授权。需单独接入并保管密钥、归档句柄和备份。

### Windows 下选择实测的 Codex 宿主

如果自行启动 Codex app-server，可在仓库根目录的 PowerShell 中用以下命令确认实测版本。将 `$exe` 作为调用方启动 `app-server --listen stdio://` 的可执行文件路径。已运行的桌面应用无需重复启动。

```powershell
$exe = & ./clients/beta8/get-tested-host.ps1
if ($exe) { & $exe --version }
```

该脚本只查找当前用户安装的 Codex 桌面版，并校验其中的可执行文件摘要。版本不匹配时停止，不下载程序、不修改 PATH 或个人配置。这里测的是预发布版，其他版本需另测。

Windows 本机使用同一份锁定的 PCRE beta.8、60 道固定题、每题授权及撤权各一次，按桌面版、CLI、CLI、桌面版顺序运行。每次都和直连 MCP 结果配对。下表是宿主往返时间，包含 PCRE 处理，未调用推理服务。

| Codex 来源和版本 | 调用数 | P95 | 最慢 | 至少 1 秒 |
| --- | ---: | ---: | ---: | ---: |
| 桌面版 0.180.0-alpha.5.1 | 240 | 35.236 ms | 61.914 ms | 0 |
| npm CLI 0.145.0 | 240 | 1425.239 ms | 5024.038 ms | 14 |

两组交付内容均与对应直连结果一致。时间由调用方逐次记录。两轮桌面版宿主内部日志只保留了 80 和 78 条，不能用于完整的内部阶段归因。另用上述脚本选定宿主，最后一条响应后等待日志写入，120 条记录全部对齐，往返 P95 为 32.977 ms。日志等待时间 6.668 秒单列。两组直连 P95 分别为 32.884 和 48.186 ms，机器负载有差异。结果仅代表这次本机测量。

## 独立复跑

[下载复验包](https://github.com/2czr/pcre-runtime/releases/download/v2.0.0-beta.8/review-beta8.zip)，用[单独的 SHA-256](https://github.com/2czr/pcre-runtime/releases/download/v2.0.0-beta.8/review-beta8.zip.sha256)核对文件，解压到空目录后运行 `node run.mjs`。需要 Node.js、npm 和 Docker 的 Linux 容器。程序创建两个临时数据库，生成 24 组随机样本，检查七个分区、引用、换版、回读、撤权和恢复等 16 类行为。运行目录保留输入、步骤和结果，便于独立复核。

## 从源码复现

如需核对 npm 包内文件，请使用 Git 标签 `v2.0.0-beta.8`。主分支的安装说明会在发布后更新。

仓库包含 TypeScript 源码和预构建模块，Docker 构建只复制所需的运行文件。运行下列命令重新生成模块并验证 SDK 及访问控制。

```sh
npm ci --ignore-scripts
npm run build
npm test
npm pack --ignore-scripts
```

[发布说明](RELEASE.md)列出了测试范围和限制。此版本是本机预发布版本，生产长稳、异机灾备、付费节省及第三方签收尚未核实。

## 七大分区怎样协同

每轮由 Core 按数据库中的分区配置和当前授权装配。管理控制约束全程，模型只接收本轮需要的内容。

| 分区 | 本轮职责 |
| --- | --- |
| 系统规则 rules | 按已批准的记录 ID 和摘要核验规则。要求强制规则时，版本不符、超预算或撤权均停止组装。 |
| 当前对话 current | 保留当前消息和近期指代。已有充分的工具证据时跳过重复检索。 |
| 历史对话 history | 保存原文和历史映射，按任务与版本回读。结束任务清理临时状态并保留原文。 |
| 工具 tools | 核验宿主提供的名称和完整契约。工具执行仍由宿主负责。 |
| 知识检索与 ID index | 在授权范围内定位候选、版本与来源。索引命中后仍核验原文，具名字段只使用允许的知识库。 |
| 临时工作区 workspace | 处理缺口与冲突，按总窗口、输出预留及分区预算筛选材料。 |
| 管理控制 governance | 负责登录绑定、分区策略、授权撤销、版本回滚和任务轨迹。 |

使用完整包或最新源码还可接入[按问题选取审核过的对话示例](examples/README.md#按问题选取审核过的对话示例)。这是单独的宿主扩展，可在完整包或客户端的 examples 目录中启用。

### 绑定策略

用控制台为相应身份创建项目及对应分区的库，配置读取、检索和注入权限。只在确有写入需求时授予写权限。将审核通过的原文保存到 rules，工具契约的 JSON 保存到 tools。按记录回读并核对版本与正文的 UTF-8 SHA-256。将实际 ID 和摘要写入本机 policies.json。以下为字段示意，不能直接照抄占位值。不要在文件里保存密钥。

```json
[
  {
    "login": "v2_codex",
    "policies": [{
      "project": "release",
      "requireRules": true,
      "rules": [{"record":"<规则记录 ID>","digest":"<64 位小写 SHA-256>"}],
      "tools": [{"name":"review.lookup","record":"<工具记录 ID>","digest":"<64 位小写 SHA-256>"}],
      "knowledgeLibraries": ["<获准用于具名字段检索的库 ID>"]
    }]
  }
]
```

DSH 使用自己的 v2_dsh 条目和自己的记录。宿主调用 context 时指定 project、task、current、query、window、reserve 和 delivery。没有工具时可用 `"delivery":{"history":"search"}`。工具契约字段为 name、description、parameters，必须与服务端批准的内容一致。处理返回值时保留 delivery.stable.system，按 delivery.stable.tools 允许的范围提供受管理工具，把 delivery.dynamic.references 作为数据处理。强制规则项目缺少 delivery 返回 400，规则不可用或预算无法容纳时返回 422。不能在失败后改用普通搜索拼装请求。

指定 topic 会同时限定规则、工具和证据的可见范围。举例来说，若必选规则属于 mandatory 而请求只选 stock，服务会返回 422。可以在同一主题内配置所需的不同分区。仅在允许访问整个项目时省略 topic。不要在失败后自动扩大查询范围。

预编译安装目录将 policies.json 放在 compose.yaml 旁，运行 安装器启用。已启用策略的项目应始终保留策略文件和 .policy-enabled。源码部署使用下列命令。更新文件后也需重新创建 API 容器并复核实际返回的规则。API 使用只读挂载，更新前后的在途请求需由宿主协调。

```sh
docker compose -f compose.yaml -f compose.policy.yaml up -d --no-deps --force-recreate --wait api
```

独立 Node 服务可设置 PCRE_POLICY_FILE 为绝对路径。策略文件只在服务启动时读取。文件中的项目与 PCRE_CONFIG 中已配置的同身份项目重复时拒绝启动。对未绑定的项目仍使用原有访问权限，单独调用 read 和 search 也仍按权限执行。

### 从安装包复跑七区协同

先加载本版本 Docker 镜像，再在装有本版本 npm 格式客户端的项目执行下列命令。测试创建随机名称的隔离 Compose 项目，写入合成记录，检查两套适配器输出、证据去重、预算缩减与回滚、任务结束、审计与撤权。结束后清理本次临时容器和卷。演练不连接外部模型。

```sh
node node_modules/pcre-runtime/scripts/seven-drill.mjs
```

### 双身份各跑 105 轮

在本仓库的 main 分支根目录运行下面的命令。准备 [完整安装包](https://github.com/2czr/pcre-runtime/releases/download/v2.0.0-beta.8/pcre-runtime-2.0.0-beta.8-full-amd64.zip)、Node.js 22.14 以上、npm 和支持 Linux amd64 的 Docker Compose。Windows 使用系统 tar，Linux 还需要 unzip。报告目录必须尚未创建。

```sh
node scripts/check-long-release.mjs pcre-runtime-2.0.0-beta.8-full-amd64.zip reports
```

脚本会检查安装包摘要、安装锁定的依赖，启动隔离的服务和两套 MCP 进程。Codex 与 DSH 适配器各核对 105 份文件，第 50 轮后更换规则并重启服务。测试会回读历史和工具结果，核对不同身份的隔离、分区限额回滚、任务结束、撤权及分页审计。执行结束后清理本次容器和数据卷，保留 `reports/long-release.json` 和逐轮日志。若 npm 依赖已有本地缓存，可追加 `--offline`。Docker 仍可能需要拉取数据库镜像。

也可在 [GitHub Actions](https://github.com/2czr/pcre-runtime/actions/workflows/long-release.yml) 查看最近的复跑和七天内的报告。测试使用公开文件和程序生成的问题，不连接收费模型，不衡量宿主界面的响应时间。

### 核对多对象合查和逐项查询

在源码根目录执行 `node scripts/check-fields.mjs 已安装客户端的完整包目录 新报告.json`。该目录需包含本版 compose.yaml 并已运行 npm ci，且本地已加载 beta.8 镜像。测试启动独立临时服务，在 32、320、1,280 个分片下核对版本更新、索引重建、回读和撤权，并记录数据库语句数和整轮时间。该测试仅覆盖 SDK 发出的字段请求。
