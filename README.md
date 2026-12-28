# PCRE Runtime

PCRE 是面向 Codex 和 DSH 的本机上下文管理服务。规则、当前对话、历史、工具、知识索引、工作区和管理控制共用一套授权与审计机制。服务使用 PostgreSQL 16，提供 Web 控制台、HTTP API、Node.js SDK、CLI 和 MCP 入口。

当前预发布版本为 `2.0.0-beta.4`。本包不含业务记录、账号、模型权重或供应商密钥。默认运行无需调用外部模型。

## 免 Git 安装

使用 Linux amd64 容器的 Docker 用户可直接[下载预编译安装包](https://github.com/2czr/pcre-runtime/releases/download/v2.0.0-beta.4/pcre-runtime-2.0.0-beta.4-docker-amd64-r3.zip)。先核对 [GitHub 发布页](https://github.com/2czr/pcre-runtime/releases/tag/v2.0.0-beta.4)上的 SHA-256，解压到一个可写的空目录，再从该目录打开终端。首次安装需要联网拉取 PostgreSQL 16 镜像。

- Windows PowerShell 执行 `./install.cmd`。
- Linux 执行 `sh install.sh`。

默认访问 http://127.0.0.1:43872/ 。首次运行前可用 PCRE_HOST_PORT 指定空闲端口，设为 0 则由 Docker 自动选择。安装器使用独立的 Compose 项目，保留解压目录和其中的 `.env` 文件可以再次启动同一实例。目录中附有停服、访问凭据和自测说明。

本页推荐安装修订 3（r3）。它保留 beta.4 应用镜像，更新了 Compose 配置。Docker 引擎重启时，API 遇到数据库未就绪或连接超时会等待并重试约 90 秒。认证失败直接报错。旧版安装目录不会自动更新。

## 从 Git 源码安装 Docker 版

需要 Docker 和 Docker Compose v2 或更高版本。推荐在空目录安装。首次构建需要联网获取镜像和已锁定的 npm 依赖。

```sh
git clone --branch main --depth 1 https://github.com/2czr/pcre-runtime.git
cd pcre-runtime
docker compose up -d --build --wait
docker compose exec -T api node modules/cli/dist/index.js accept
```

打开 [本机控制台](http://127.0.0.1:43872/)。验收命令写入测试记录，检查读回、检索、上下文注入和撤权，成功返回 `revoked` 为 true。服务状态可用 `docker compose ps` 查看。secret 与 init 是一次性任务，完成后正常退出。数据库没有发布主机端口。

[下载发布文件](https://github.com/2czr/pcre-runtime/releases/tag/v2.0.0-beta.4)也可以获得安装包。安装目录的 `compose.yaml` 读取 `PCRE_HOST_PORT`，默认使用 43872。多个实例需使用不同端口和 Compose 项目名。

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

需要 Node.js 22.14 或更高版本。使用 GitHub 发布的 npm 压缩包可直接安装客户端。

```sh
npm install --ignore-scripts https://github.com/2czr/pcre-runtime/releases/download/v2.0.0-beta.4/pcre-runtime-2.0.0-beta.4.tgz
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

`orderCount` 仅用于宿主已明确选择字段的只读计数工具，会保留所有字段。`verifiedCount` 由宿主提供授权读取函数、任务、规则摘要和字段白名单。输入文件必须是 JSON.stringify 生成的 UTF-8 原始字节。SDK 校验原文、归档回执及任务权限，区分首次命中、草稿纠正与未提供草稿。类型定义见 [count.ts](packages/sdk/src/count.ts)。

如需在回答发送前校验工具计数，可参考[宿主接入示例](examples/README.md)。示例缓冲文本草稿，仅将通过规则、来源和归档回读检查的数字发给客户端。需由宿主显式接入。

对于经过授权的纯文本源码审阅，可按[压缩后继续会话的说明](examples/README.md#codex-自动压缩后的源码审阅)接入。该示例会将每轮原文归档，并在宿主裁剪前后校验可见的连续历史。

附件和大型工具结果可选用[宿主冷存储](examples/README.md#附件和大型工具结果的冷存储)。文件由宿主加密存放，读取前核验 PCRE 授权。需单独接入并保管密钥、归档句柄和备份。

## 从源码复现

仓库包含 TypeScript 源码和预构建模块，Docker 构建只复制所需的运行文件。运行下列命令重新生成模块并验证 SDK 及访问控制。

```sh
npm ci --ignore-scripts
npm run build
npm test
npm pack --ignore-scripts
```

[发布说明](RELEASE.md)列出了测试范围和限制。此版本是本机预发布版本，生产长稳、异机灾备、付费节省及第三方签收尚未核实。
