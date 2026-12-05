# WSL remote workspace support plan

## Background

Spark currently supports SSH and Docker remote connections. This document records the implementation plan for WSL (Windows Subsystem for Linux) support.

## Implementation status

### ✅ Done

- [x] `WSLBackend` class (`packages/server/src/remote/wsl-backend.ts`)
- [x] `WSLDetect` utility (`packages/server/src/remote/wsl-detect.ts`)
- [x] The `createRemoteBackend` factory supports wsl (`packages/server/src/remote/create-backend.ts`)
- [x] UI layer: KindStep adds a WSL option
- [x] UI layer: SettingsStep supports a WSL form
- [x] UI layer: ConnectingStep supports WSL
- [x] Internationalized copy (en-US / zh-CN)
- [x] The feedback module supports WSL connection failures

## Core differences between SSH and WSL

| Dimension | SSH | WSL |
|------|-----|-----|
| Connection method | TCP network protocol, ssh2 library | Local child process, wsl.exe |
| Authentication | Password/private key/SSH Agent | Windows user identity (no authentication needed) |
| File system | SFTP / exec pipe | Windows path mapping `\\wsl$\Distro` |
| Deployment path | Remote `~/.spark/server` | WSL path `/home/user/.spark/server` |

## Current release lifecycle

WSL uses a window-scoped pooled Remote Host: logical workspace sessions in the same window with the same normalized distro/user
share one Host, one `wsl.exe` server launcher and one `zcode-server`. Each session still keeps its own
`remoteSessionId`, attachment and `workspaceKey`. Minimizing, hiding to the tray, renderer reload, and a phone `/remote`
attachment disconnecting do not destroy the Host directly.

```text
单 workspace 最后引用关闭
  -> Host 按 workspace generation 释放 preparation/Agent runtime
  -> 有 running task 时延迟到 terminal
  -> 同 workspace 快速重开先等待 acquire ACK，再 attach RPC port

最后 Host owner 关闭
  -> 保留 60 秒 idle TTL，期间可复用同一 Host/server

真实关窗 / app quit / update install
  -> RemoteSessionManager 快照并去重 Remote Host
  -> Main 发送 Host Dispose，并等待 Host 退出
  -> Host 分阶段释放 services
  -> RemoteConnection 同步 stdin.end()，等待远端 stdio close
  -> WSLBackend 等待自己创建的 wsl.exe 子进程退出
  -> grace timeout 后只 kill 该 backend 记录的 child
```

The release process must not call `wsl --terminate` or `wsl --shutdown`. A WSL distro may still show Running, which is a distro-level
running state and does not mean Spark's Host, `wsl.exe` or the remote `zcode-server` is still held. Any fallback may act only on
the child processes the current backend explicitly spawned, and must not scan by process name or terminate the user's other tasks in the same distro.

Main's Remote Host set includes the WSL/SSH shared Host, the Docker/Server dedicated Host and the Bot remote runtime.
App quit and update install use the same idempotent wait barrier; once the barrier starts, creating a new Remote Host is rejected, so new processes do not land outside the snapshot.

## Plan: composition pattern + unified interface

### Core idea

Reuse the `IRemoteBackend` interface (`packages/server/src/remote/backend.ts`), and create a `WSLBackend` implementation class that replaces ssh2 with a `wsl.exe` child process.

### Directory structure

```
packages/server/src/remote/
├── ssh-backend.ts          # 现有 SSH 实现
├── wsl-backend.ts          # 新增 WSL 实现
├── backend.ts              # IRemoteBackend 接口
├── connect.ts              # 连接流程编排（需修改）
└── detectEnv.ts            # 环境检测（可复用）
```

### WSLBackend implementation

```typescript
// packages/server/src/remote/wsl-backend.ts
import { spawn, execSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { Emitter } from "@spark/rpc";
import type {
  IRemoteBackend,
  RemoteEnvironment,
  StdioStream,
} from "@spark/server/remote/backend.js";

export interface WSLBackendOptions {
  distribution?: string;  // WSL 分发版名称，如 "Ubuntu"
}

export class WSLBackend implements IRemoteBackend {
  private readonly distro: string;
  private disposed = false;
  private readonly disconnectEmitter = new Emitter<RemoteDisconnectEvent>();
  readonly onDidDisconnect = this.disconnectEmitter.event;

  constructor(options: WSLBackendOptions = {}) {
    this.distro = options.distribution || "Ubuntu";
  }

  // 1. 检测环境：直接执行 wsl 命令
  async detect(): Promise<RemoteEnvironment> {
    const platform = await this.execSimple("uname -s").catch(() => "Linux");
    const arch = await this.execSimple("uname -m").catch(() => "x86_64");
    return { platform, arch };
  }

  // 2. 上传文件：Windows -> WSL 路径
  async upload(localPath: string, remotePath: string): Promise<void> {
    const wslDest = this.toWSLPath(remotePath);
    // 使用 wsl.exe cp 或 exec cat
    await this.execSimple(`mkdir -p "$(dirname '${wslDest}')" && cat > '${wslDest}'`);
  }

  // 3. 执行命令：wsl.exe --exec
  //    必须用 --exec 而不是 `--`：不带 --exec 时 wsl.exe 会把原始命令行整段交给用户默认 shell `-c`，
  //    Node 加的双引号会让外层 shell 先展开 `"$var"`，局部变量在到达 bash -lc 前就变成空串
  //    （2026-09-14 WSL 连接误报「远端缺少 tar」的根因）。--exec 按 CommandLineToArgvW 解析后直接 exec。
  async exec(command: string): Promise<StdioStream> {
    const proc = spawn("wsl.exe", ["--distribution", this.distro, "--exec", "bash", "-c", command], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    return {
      stdin: proc.stdin!,
      stdout: proc.stdout!,
      stderr: proc.stderr!,
      onClose: (callback: (code: number) => void) => {
        proc.on("close", (code) => callback(code ?? 0));
      },
    };
  }

  // 4. 检查文件存在
  async exists(remotePath: string): Promise<boolean> {
    const wslPath = this.toWSLPath(remotePath);
    const result = await this.execSimple(`test -f "${wslPath}" && echo OK`);
    return result.trim() === "OK";
  }

  // 5. 读取文件
  async readFile(remotePath: string): Promise<string> {
    const wslPath = this.toWSLPath(remotePath);
    return this.execSimple(`cat "${wslPath}"`);
  }

  // 工具方法：Windows 路径 -> WSL 路径
  private toWSLPath(path: string): string {
    // ~ 展开为 /home/user/
    if (path.startsWith("~")) {
      return path.replace("~", this.getHomeDir());
    }
    return path;
  }

  private getHomeDir(): string {
    try {
      return execSync(`wsl.exe --distribution ${this.distro} --exec bash -c "printf %s \\$HOME"`, {
        encoding: "utf-8",
      }).trim();
    } catch {
      return "/home/user";
    }
  }

  dispose(): void {
    this.disposed = true;
    this.disconnectEmitter.dispose();
  }
}
```

### Connection flow changes

```typescript
// packages/server/src/remote/connect.ts
import { SSHBackend } from "./ssh-backend.js";
import { WSLBackend } from "./wsl-backend.js";
import type { IRemoteBackend } from "./backend.js";

export type RemoteBackendType = "ssh" | "wsl";

export interface RemoteConnectOptions {
  type: RemoteBackendType;
  // SSH 选项
  host?: string;
  port?: number;
  username?: string;
  // WSL 选项
  distribution?: string;
  // 通用选项
  privateKeyPath?: string;
  password?: string;
}

export function createRemoteBackend(options: RemoteConnectOptions): IRemoteBackend {
  switch (options.type) {
    case "wsl":
      return new WSLBackend({ distribution: options.distribution });
    case "ssh":
    default:
      return new SSHBackend({
        host: options.host!,
        port: options.port,
        username: options.username!,
        privateKeyPath: options.privateKeyPath,
        password: options.password,
      });
  }
}
```

## Key implementation details

### 1. WSL path conversion

WSL has two ways of access:
- WSL internal path: `/home/user/.spark`
- Windows access to WSL: `\\wsl$\Ubuntu\home\user\.spark`

But to stay consistent with SSH, using the WSL internal path is recommended.

### 2. File upload optimization

Currently SSH uses SFTP + exec fallback; WSL can:
- Small files: `wsl.exe --exec cat` + stdin pipe
- Large files: consider `wsl.exe cp` or writing directly to the `\\wsl$\Distro` path

### 3. Deploying zcode-server

Exactly the same as SSH:
```bash
# SSH
ssh user@host "SPARK_SERVER_RUNTIME_ROOT=~/.spark/server ~/.spark/server/node ..."

# WSL
wsl.exe --exec bash -c "SPARK_SERVER_RUNTIME_ROOT=~/.spark/server ~/.spark/server/node ..."
```

### 4. Detecting available WSL distros

```typescript
export async function listWSLDistributions(): Promise<string[]> {
  const output = execSync("wsl.exe --list --quiet", { encoding: "utf-8" });
  return output.split("\n").map((s) => s.trim()).filter(Boolean);
}
```

## UI layer changes

The connection dialog needs:
1. Add a connection type choice: SSH / WSL
2. SSH mode: show host, port, username, authentication method
3. WSL mode: show a distro choice (reading the available list by default)

## Risks and notes

1. **WSL version**: WSL2 is required (supports `wsl.exe --exec`)
2. **Path separator**: Windows uses `\`, WSL uses `/`
3. **Permissions**: WSL runs as the current Windows user, with no extra authentication
4. **Performance**: WSL communication is faster than SSH (local process vs TCP)
5. **Platform limit**: available only on the Windows desktop

## Implementation order

1. ✅ Define the `IRemoteBackend` interface (already exists)
2. 📝 Implement the `WSLBackend` class
3. 📝 Modify `connect.ts` to support creating a WSL backend
4. 📝 Add the WSL connection option in the UI layer
5. 📝 Test the deployment flow
