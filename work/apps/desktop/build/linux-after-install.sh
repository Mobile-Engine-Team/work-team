#!/bin/bash

# MobileWork deb/rpm 公共安装步骤；录制授权片段由构建期发布策略决定是否拼入。
# installDir 是 electron-builder 的统一 Linux 安装路径；commandName 是 /usr/bin 下的
# 入口名，可以和实际程序名 executable 不同。
executable_path='${installDir}/${executable}'
executable_link='/usr/bin/${commandName}'
alternative_link='/etc/alternatives/${executable}'

install_mobilework_link() {
    local link_target
    if [[ -L "$executable_link" ]]; then
        link_target=$(readlink "$executable_link") || return 1
        if [[ "$link_target" != "$executable_path" && "$link_target" != "$alternative_link" ]]; then
            echo '[MobileWork] Existing unrelated executable link preserved.' >&2
            return 0
        fi
    elif [[ -e "$executable_link" ]]; then
        echo '[MobileWork] Existing executable file preserved; command link was not installed.' >&2
        return 0
    fi
    if command -v update-alternatives >/dev/null 2>&1; then
        if [[ -L "$executable_link" && "$link_target" != "$alternative_link" ]]; then
            rm -f -- "$executable_link" || return 1
        fi
        if update-alternatives --install "$executable_link" '${executable}' "$executable_path" 100; then
            return 0
        fi
        echo '[MobileWork] alternatives registration failed; trying an owned direct link.' >&2
    fi
    # A failed alternatives operation may have left a managed link. Do not
    # overwrite that link or an administrator's replacement with a fallback.
    if [[ -L "$executable_link" ]]; then
        link_target=$(readlink "$executable_link") || return 1
        [[ "$link_target" == "$executable_path" ]] || return 1
    elif [[ -e "$executable_link" ]]; then
        return 1
    fi
    ln -sfn -- "$executable_path" "$executable_link"
}
if ! install_mobilework_link; then
    echo '[MobileWork] Command link setup failed; installation continues.' >&2
fi

# ---- MobileWork 改动：无条件给 chrome-sandbox 设 setuid ----------------------
#
# 上游模板在这里先探测 user namespaces，可用就 chmod 0755（去掉 s 位）、不可用才 4755：
#
#     if ! { [[ -L /proc/self/ns/user ]] && unshare --user true; }; then
#         chmod 4755 '.../chrome-sandbox' || true
#     else
#         chmod 0755 '.../chrome-sandbox' || true
#     fi
#
# 问题是这个探测跑在**安装期、以 root 身份**，而 MobileWork 是**普通用户**运行的。
# root 创建 user namespace 通常不受 kernel.unprivileged_userns_clone=0 的限制，于是
# `unshare --user true` 成功 → 走 0755 分支去掉 s 位；等普通用户启动时 userns 又用不了，
# Chromium 回退到 SUID helper，发现没有 s 位就直接 FATAL 中止：
#
#     FATAL:setuid_sandbox_host.cc(163)] The SUID sandbox helper binary was found,
#     but is not configured correctly. ... owned by root and has mode 4755.
#
# 实测现场（4.19 内核的老发行版）正是 `-rwxr-xr-x root root` —— 属主对、s 位没了。
#
# 因此改为无条件 4755，并显式 chown（上游只 chmod；属主不是 root 时 setuid 位无效）。
# 这不降低安全性：Chromium 仍优先使用 user namespaces 沙箱，SUID helper 只是回退路径，
# 上游 Chrome 官方 deb 包本身也一直是 4755。
sandbox_path='${installDir}/chrome-sandbox'
if [[ -f "$sandbox_path" && ! -L "$sandbox_path" ]]; then
    chown root:root "$sandbox_path" || echo '[MobileWork] chrome-sandbox ownership setup failed; installation continues.' >&2
    chmod 4755 "$sandbox_path" || echo '[MobileWork] chrome-sandbox mode setup failed; installation continues.' >&2
    if [[ "$(stat -c '%u:%g:%a' "$sandbox_path")" != 0:0:4755 ]]; then
        echo '[MobileWork] chrome-sandbox must be root:root with mode 4755; configuration is incomplete.' >&2
    fi
else
    echo '[MobileWork] chrome-sandbox is missing or is not a regular installed file; configuration is incomplete.' >&2
fi
# ---- MobileWork 改动结束 ----------------------------------------------------

# ---- MobileWork 安装期不做解压（与 macOS/Windows 口径一致） ------------------
#
# python/node/libreoffice sidecar 与 presets/opencode-plugin-seed 在 deb/rpm 里只带压缩包
# （scripts/linux-install-archives.mjs 的分流打包）。这些压缩包**不在安装期解压**，而是由
# 应用首次运行时解到用户数据目录的组件目录（见 electron/main.mjs 的启动解压与
# electron/mobilework/{sidecar,resource}-archives.mjs 的 ensurePackaged*Archives）。
# 三个平台走同一条路径的理由：macOS 整体签名后不能再改包内结构，dpkg/rpm 逐文件校验
# 与 postinst 提权行为在各发行版上不一致，运行期解压只需要用户对自己的数据目录有写权限。
# 安装期解压失败在 postinst 里只能告警，会把包留成 half-configured，对非技术用户更难收拾。
# ---- MobileWork 安装期解压结束 -----------------------------------------------

# 发布引擎标记由 beforePack 生成，回切引擎时不执行残留的沙箱安装器。
mw_sandbox_root='${installDir}/resources/mobile-coder-sandbox'
if [[ -f "$mw_sandbox_root/linux-engine-provider" ]]; then
    case "$(cat "$mw_sandbox_root/linux-engine-provider")" in
        mobile-coder)
            case "$(uname -m)" in
                x86_64) mw_sandbox_arch=x64 ;;
                aarch64|arm64) mw_sandbox_arch=arm64 ;;
                *) echo 'MobileWork: unsupported sandbox architecture' >&2; exit 1 ;;
            esac
            /bin/sh "$mw_sandbox_root/linux-$mw_sandbox_arch/setup.sh" || exit 1
            ;;
        opencode) ;;
        *) echo 'MobileWork: invalid engine installation marker' >&2; exit 1 ;;
    esac
elif [[ -f '${installDir}/resources/mobile-coder-runtime/manifest.json' ]]; then
    echo 'MobileWork: missing sandbox installation marker' >&2
    exit 1
fi
# 正常卸载在 beforeRemove 调用供方卸载器；升级和仍有其他安装时保留共享沙箱。

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi
