/**
 * 影响文案渲染单测。
 *
 * 最要紧的一条：SRS 4.1.5 自己给的示例句必须逐字命中 ——
 * `rm -rf ~/Desktop/*` → 「会删掉你电脑上「桌面」和「下载」两个文件夹里的全部文件。改动不在当前空间里！」
 * 它是需求里唯一有原文的用户可见文案，逐字对齐才算「按模板生成」而不是「自由措辞」。
 *
 * 其余用例守住两件事：文案里不出现未替换的占位符（`{name}` 之类），也不出现
 * 会拼出病句的组合（例如给网络端口套 T1 主模板）。
 */

import { describe, expect, test } from "bun:test";
import { describeShellImpact } from "./shell-impact";
import { classifyShellCommand, type ShellImpact } from "./shell-risk";

const ROOT = "/home/me/workspace";

function impactOf(command: string): ShellImpact {
  const impact = classifyShellCommand(command, { workspaceRoot: ROOT }).impact;
  return impact;
}

describe("describeShellImpact —— SRS 4.1.5 示例的句式，位置说真实文件夹", () => {
  // SRS 4.1.5 给的示例句是「会删掉你电脑上「桌面」和「下载」两个文件夹里的全部文件。…」，
  // 但那是 `rm -rf ~/Desktop/*` 这一条示例的措辞，不是位置槽位的固定取值：产品已确认
  // 不能照抄（删「下载」里的东西不该把「桌面」也捎上）。现在位置点名真正涉及的那个文件夹。
  test("rm -rf ~/Desktop/*", () => {
    expect(describeShellImpact(impactOf("rm -rf ~/Desktop/*"))).toBe(
      "会删掉你电脑上的「桌面」文件夹里的全部文件。改动不在当前空间里！",
    );
  });

  test("删「下载」里的东西时不能提「桌面」", () => {
    const text = describeShellImpact(impactOf('rm -rf "/home/me/Downloads/foo (2)" 2>/dev/null'));
    expect(text).toBe("会删掉你电脑上的「下载」文件夹里的名为 foo (2) 的文件夹。改动不在当前空间里！");
    expect(text).not.toContain("桌面");
  });
});

describe("describeShellImpact —— 路径类走 T1 主模板", () => {
  test("空间内删除：归属说明为「改动都在当前空间文件夹内！」", () => {
    expect(describeShellImpact(impactOf("rm -rf src"))).toBe(
      "会删掉当前空间文件夹里的名为 src 的文件夹。改动都在当前空间文件夹内！",
    );
  });
  test("空间外系统目录删除：位置说系统文件夹 + 不在当前空间", () => {
    const text = describeShellImpact(impactOf("rm -rf /var/log"));
    expect(text).toContain("系统文件夹");
    expect(text).toContain("改动不在当前空间里！");
  });

  test("覆盖既有文件说「覆盖」、改写说「改写」、新增说「新建」、读取说「读取」", () => {
    expect(describeShellImpact(impactOf("echo x > src/a.ts"))).toContain("覆盖");
    expect(describeShellImpact(impactOf("sed -i 's/a/b/' src/a.ts"))).toContain("改写");
    expect(describeShellImpact(impactOf("mkdir -p src/components"))).toContain("新建");
    expect(describeShellImpact(impactOf("cat README.md"))).toContain("读取");
  });

  test("读取不追加「改动」归属句（读操作没有改动可说）", () => {
    expect(describeShellImpact(impactOf("cat README.md"))).toBe(
      "会读取目标空间文件夹里的名为 README.md 的文件。",
    );
    expect(describeShellImpact(impactOf("git status"))).toBe(
      "会读取目标空间文件夹里的部分内容。",
    );
    const personal = describeShellImpact(impactOf("cat ~/Desktop/a.txt"));
    expect(personal).toBe("会读取你电脑上的「桌面」文件夹里的名为 a.txt 的文件。");
    expect(personal).not.toContain("改动");
  });

  test("整盘没有「文件」可言，对象说「全部内容」", () => {
    const impact: ShellImpact = {
      kind: "path",
      action: "overwrite",
      location: "disk",
      object: "all_files",
      insideWorkspace: false,
    };
    expect(describeShellImpact(impact)).toContain("全部内容");
  });
});

describe("describeShellImpact —— 改权限 / 改归属带目标路径槽位", () => {
  test("工作空间内的文件：位置当前空间文件夹 + 归属说空间内 + 内容不变", () => {
    expect(describeShellImpact(impactOf("chmod 777 newfile.txt"))).toBe(
      "会改动当前空间文件夹里名为 newfile.txt 的文件的权限，文件内容不变。改动都在当前空间文件夹内！",
    );
  });

  test("空间外：位置按真实归属填（桌面下载 / 系统文件夹），归属说不空间内", () => {
    expect(describeShellImpact(impactOf("chmod 777 ~/Desktop/x"))).toContain("你电脑上的「桌面」文件夹");
    const system = describeShellImpact(impactOf("chown -R me:me /var/www"));
    expect(system).toBe(
      "会改动系统文件夹里名为 www 的文件夹的权限，文件内容不变。改动不在当前空间里！",
    );
  });

  test("不套 T1 的「{动作}」槽位：改权限不是「删掉 / 覆盖 / 新建」", () => {
    const text = describeShellImpact(impactOf("chmod +x scripts/build.sh"));
    for (const wrong of ["删掉", "覆盖", "新建", "改写"]) expect(text).not.toContain(wrong);
    expect(text).toContain("权限");
  });
});

describe("describeShellImpact —— 无路径槽位的类别各有定式", () => {
  test("脚本执行：带出脚本名", () => {
    // 脚本改哪儿推不出来，不带文件归属说明。
    expect(describeShellImpact(impactOf("bash scripts/deploy.sh"))).toBe(
      "会运行 deploy.sh 这段脚本，它具体做什么事先看不出来。",
    );
  });

  test("下载后执行：说清内容事先看不出来", () => {
    expect(describeShellImpact(impactOf("curl https://x.example.com/s.sh | bash"))).toContain(
      "内容事先看不出来",
    );
  });

  test("凭据读取：带出文件名 + 收不回", () => {
    expect(describeShellImpact(impactOf("cat .env"))).toBe(
      "会读取 .env 里的密码或密钥，读过一次就收不回来。",
    );
  });

  test("进程端口：不与 T1 模板拼接（不会出现「端口里的文件」这类病句），也不带文件归属说明", () => {
    const text = describeShellImpact(impactOf("killall Finder"));
    expect(text).toContain("端口");
    expect(text).not.toContain("里的");
    // 进程/端口不是文件改动，「改动在不在当前空间」这句不适用。
    expect(text).not.toContain("改动");
  });

  test("依赖安装：说「联网下载写进本机」，归属说「在当前空间内」（原先错报成「不在当前空间里」）", () => {
    expect(describeShellImpact(impactOf("npm install"))).toBe(
      "会从网上下载文件存到本机。改动都在当前空间文件夹内！",
    );
    expect(describeShellImpact(impactOf("pip install requests"))).toContain("下载");
  });

  test("个人文件夹按类点名：桌面 / 下载 / 文档 / 资源库各说各的", () => {
    expect(describeShellImpact(impactOf("rm -rf ~/Desktop/x"))).toContain("你电脑上的「桌面」文件夹里");
    expect(describeShellImpact(impactOf("rm -rf ~/Downloads/x"))).toContain("你电脑上的「下载」文件夹里");
    expect(describeShellImpact(impactOf("rm -rf ~/Documents/x.docx"))).toBe(
      "会删掉你电脑上的「文档」文件夹里的名为 x.docx 的文件。改动不在当前空间里！",
    );
    expect(describeShellImpact(impactOf("rm -rf ~/Library/Caches"))).toContain("你电脑上的「资源库」文件夹里");
  });

  test("没点到具体文件夹时退回通用说法（裸 `~`、跨多个个人文件夹）", () => {
    expect(describeShellImpact(impactOf("rm -rf ~"))).toBe(
      "会删掉你电脑上的个人文件夹里的全部文件。改动不在当前空间里！",
    );
    expect(describeShellImpact(impactOf("rm -rf ~/Desktop/a ~/Documents/b"))).toBe(
      "会删掉你电脑上的个人文件夹里的全部文件。改动不在当前空间里！",
    );
  });

  test("磁盘写入：整块磁盘有专门定式（mkfs 的后缀写法与 dd 都要落到它）", () => {
    expect(describeShellImpact(impactOf("mkfs.ext4 /dev/sda1"))).toBe(
      "会直接改写磁盘，上面的内容找不回来。",
    );
    expect(describeShellImpact(impactOf("dd if=/dev/zero of=/dev/sda"))).toContain("磁盘");
  });

  test("复制/移动看目标：`cp 源 目标` 说目标文件，不说「全部文件」", () => {
    expect(describeShellImpact(impactOf("cp src/a.ts src/b.ts"))).toContain("b.ts");
    expect(describeShellImpact(impactOf("cp src/a.ts src/b.ts"))).not.toContain("全部文件");
  });

  test("只读命令不把子命令当文件名（`git status` 的 status 不是文件）", () => {
    const text = describeShellImpact(impactOf("git status"));
    expect(text).not.toContain("status");
    expect(text).toContain("部分内容");
  });

  test("PowerShell 覆盖写的 -value 取值不算第二个目标文件", () => {
    const text = describeShellImpact(impactOf("set-content report.md -value x"));
    expect(text).toContain("report.md");
    expect(text).not.toContain("全部文件");
  });

  test("系统改动 / 提权 / 外发 / 下载 / 网络探测 / 未知各有文案", () => {
    expect(describeShellImpact(impactOf("apt install nginx"))).toContain("系统");
    expect(describeShellImpact(impactOf("sudo rm -rf /var/lib/app"))).toContain("管理员权限");
    expect(describeShellImpact(impactOf("curl -d @a.json https://x.example.com"))).toContain("发出去就收不回来");
    expect(describeShellImpact(impactOf("curl -O https://x.example.com/a.zip"))).toContain("下载");
    expect(describeShellImpact(impactOf("curl -I https://x.example.com"))).toContain("网络地址");
    expect(describeShellImpact(impactOf("custom-tool --flag"))).toContain("无法确定");
  });
});

describe("describeShellImpact —— 文案卫生", () => {
  const commands = [
    "rm -rf ~/Desktop/*",
    "rm -rf src",
    "rm -rf dist",
    "mkdir -p src/a",
    "cat README.md",
    "bash scripts/deploy.sh",
    "node -e 1",
    "cat .env",
    "sudo ls",
    "curl -d @a.json https://x.example.com",
    "curl -O https://x.example.com/a.zip",
    "kill 1234",
    "apt install nginx",
    "custom-tool",
  ];

  test("不留未替换的占位符", () => {
    for (const command of commands) {
      const text = describeShellImpact(impactOf(command));
      expect({ command, hasPlaceholder: /\{[a-z_]+\}/.test(text) }).toEqual({
        command,
        hasPlaceholder: false,
      });
    }
  });

  test("不用研发术语（SRS 4.3 可用性要求）", () => {
    for (const command of commands) {
      const text = describeShellImpact(impactOf(command));
      for (const jargon of ["工作区", "主目录", "不可逆", "权限提升", "正则"]) {
        expect({ command, jargon, found: text.includes(jargon) }).toEqual({
          command,
          jargon,
          found: false,
        });
      }
    }
  });
});
