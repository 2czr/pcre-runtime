# PCRE 2.0.0-beta.5 完整安装包 r2

需要可用的 Linux amd64 Docker 和 Docker Compose v2 或更高版本。首次使用需要联网拉取固定摘要的 PostgreSQL 16 镜像。本包内含 PCRE 应用镜像，无须 Git、Node.js 或本地编译。请先将压缩包的 SHA-256 与 GitHub 发布页核对，再解压到可写的空目录。请保留整个目录和隐藏文件 .env。

在该目录打开终端。Windows PowerShell 执行 `./install.cmd`，Linux 执行 `sh install.sh`。安装器会核对镜像和配置摘要，在运行前检查同名镜像。遇到同名异版镜像会停止。新建的 .env 记录随机项目名和本机端口，重新运行会继续使用该项目和数据卷。

控制台默认在 http://127.0.0.1:43872/ 打开。如果端口已用，首次执行前在 PowerShell 设置 `$env:PCRE_HOST_PORT='43873'`，Linux 使用 `PCRE_HOST_PORT=43873 sh install.sh`。也可以设置为 0 让 Docker 选择空闲端口，实际地址以安装末尾的输出为准。首次启动后按 .env 中记录的端口工作。请勿在不同安装目录之间复制 .env。

在相同目录内使用以下命令。运行这些命令前应取消外部的 COMPOSE_PROJECT_NAME 和 PCRE_HOST_PORT 覆盖。

- `docker compose ps` 查看服务。
- `docker compose exec -T api node modules/cli/dist/index.js accept` 写入测试数据，检查读取、检索、注入和撤权。
- `docker compose exec -T api node docker/identity.mjs control` 在私有终端显示管理员凭据。请勿转发、截图或写入日志。将 control 换为 codex 或 dsh 可取得对应宿主的业务凭据。
- `docker compose stop` 停止服务并保留卷。再次运行安装器启动服务。

本包用于全新安装。禁止连接已有生产数据目录。不要使用 `docker compose down -v`，该命令会删除数据卷。迁移或升级前请备份 pgdata、owner 和 state 三个卷，并安全保管凭据。详见 [PCRE GitHub 文档](https://github.com/2czr/pcre-runtime/blob/v2.0.0-beta.5/README.md)。

## 七分区策略

安装时默认创建七个分区模板和本机身份。规则、工具和知识库需要管理员显式批准。按 [策略绑定说明](https://github.com/2czr/pcre-runtime/blob/v2.0.0-beta.5/README.md) 建库并授权后，在本目录保存 policies.json，重新执行安装器。安装器记录 .policy-enabled，策略文件丢失时将拒绝再次启动。不要用仅包含 compose.yaml 的 up 命令跳过已启用的策略。更新策略后重新执行安装器。它按文件摘要判断是否需要重建 API 容器，重建时连接会短暂中断。数据库和数据卷保留。策略文件必须为普通文件，不能使用符号链接。切换前请让宿主暂停发送，安装失败时不要继续发送请求。

## 随包提供的宿主客户端

服务端单独使用 Docker 即可。宿主接入可选。压缩包另附经发布校验的 beta.5 客户端、锁定的依赖版本、审核示例扩展、测试和七分区演练。以下命令从本目录执行，需要 Node.js 22.14 或更高版本、npm 和可访问依赖的网络或本地缓存。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --test tests/approved-examples.mjs
node scripts/seven-drill.mjs --approved-examples
```

最后一条命令使用独立的临时项目验证 DSH 和 Codex 两个入口，不改动安装实例，不调用外部模型。请在安装器成功加载镜像之后运行。宿主扩展由调用方按[接入说明](examples/README.md#按问题选取审核过的对话示例)显式启用，审核通过后才可进入请求。只安装 Docker 不会自动替用户批准规则、工具或知识库。

## 已有 beta.5 预编译安装目录

先停止宿主发送请求并完成备份。将完整安装包解压到临时空目录，核验校验值。仅将 install.cmd、install.sh、compose.policy.yaml 三个文件一起更新到原 beta.5 预编译安装目录，确认原 compose.yaml 与新版完全一致。保留原 .env、.policy-enabled、policies.json 和数据卷。回到原目录重新运行安装器，核实实际请求收到的是新策略后再恢复流量。可选的客户端文件可留在独立的新目录。不要覆盖其他项目的 package.json 或依赖锁文件。
