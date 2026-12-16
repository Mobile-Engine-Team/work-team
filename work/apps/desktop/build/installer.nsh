; MobileWork NSIS 自定义安装/卸载逻辑。
;
; electron-builder 会自动包含 build/installer.nsh，安装完成时调用 customInstall 宏、
; 卸载时调用 customUnInstall 宏。
;
; customCheckAppRunning：覆盖安装(升级)开始前，先按上游逻辑关掉 MobileWork.exe，再补
; 杀本安装目录下残留的 sidecar 进程。上游 _CHECK_APP_RUNNING 只 taskkill
; ${APP_EXECUTABLE_FILENAME} 这一个镜像名，而 python/node/libreoffice/opencode 都装在
; $INSTDIR\resources\sidecars\ 里、镜像名各不相同 —— 它们幸存下来会:
;   1) 占着 $INSTDIR 里的文件句柄，让首启解压（electron/runtime.mjs 的
;      ensurePackaged*Archives）写不进组件目录，装出新旧混合的 sidecar 目录；
;   2) 继续持有 opencode 的 Flock 锁(心跳新鲜、不会被判死锁)，新版启动后引擎
;      bootstrap 永久卡死。
;
; customInstall：覆盖安装(升级)后强制刷新 Windows 图标缓存。品牌图标从「聚智」换成
; 「九天」时，exe 路径 / 快捷方式路径 / 图标索引全部未变、只有 icon.ico 内容变了，
; Explorer 会继续绘制缓存里的旧图标，导致桌面快捷方式仍显示旧版聚智(而任务栏因走
; 运行时 nativeImage 已是新版九天)。这里通知 shell 刷新关联并重建图标缓存。
;
; customUnWelcomePage：用 nsDialogs 自绘「卸载提醒」页替换系统 MessageBox 与
; 默认 MUI 欢迎页。不启动应用。文案/勾选/双按钮按产品稿；Win32 控件无法做到
; 应用内弹窗那种圆角卡片，但卸载逻辑仍全部留在安装器里。
; 本页会隐藏父窗口 Next/Cancel/Back；nsDialogs::Show 返回后必须还原，否则后续
; 完成页没有「完成」、标题栏关闭（IDCANCEL / SC_CLOSE）也无响应。
; 覆盖升级（--updated 参数，FileFunc 原生解析）与静默 /S 跳过该页。
; 再想想 = 中止卸载（程序仍留在本机）。nsDialogs OnClick 里的 Quit 会被推迟到翻页
; 才生效，而本页藏了 Next/Cancel，必须发 WM_NOTIFY_OUTER_NEXT + NOTIFY_BYE_BYE。
;
; customUnInstall：按欢迎页勾选结果决定是否清数据（默认保留）。
;
; 环境相关路径由 scripts/electron-builder-run.mjs 写入 installer-env.nsh
; （MW_WORKSPACE_DIR / MW_DATA_DIR / MW_APP_ID），使 prod 与 uat 卸载只清各自的
; 数据根，互不踩踏。
;
; 涉及目录（Windows，以 prod 为例；公众版为 cmcc\MobileWork / cmcc\.mobilework，
; UAT 为 cmcc\MobileWork_uat / cmcc\.mobilework_uat）：
;   %USERPROFILE%\<MW_WORKSPACE_DIR>     默认工作区(会话/项目文件，含 .opencode)
;   %USERPROFILE%\<MW_DATA_DIR>          统一根目录(config/electron/xdg/账号数据等)
;   %APPDATA%\<MW_APP_ID>                历史 Electron userData(早期版本；现 userData 在
;                                        %USERPROFILE%\<MW_DATA_DIR>\electron 下)
;
; 以上为用户数据目录，仅在勾选「同时删除全部本地用户数据」时清除。
; 应用缓存/临时目录（%TEMP% 下的案例包解包暂存与引擎 catalog 预热目录、早期
; electron-updater 的 %LOCALAPPDATA%\<packageName>-updater 下载缓存）无法确认归属，
; 保留给系统回收，不在卸载时删除。
;
; 不再删除跨环境共享路径（.opencode / .config\mobilework / .openwork / 全局 XDG
; opencode）。卸 UAT 不得误伤 prod；引擎数据已收进 ${MW_DATA_DIR}\xdg。

!include "installer-env.nsh"
!include "nsDialogs.nsh"
!include "WinMessages.nsh"
; FileFunc：un.MwUninstallReminder 用 ${un.GetParameters}/${un.GetOptions} 原生
; 解析命令行（检测 --updated）。multiUser.nsh 虽也会引入它，但显式声明以免依赖
; electron-builder 内部的 include 顺序（StdUtils 插件目录注册正是栽在顺序上）。
!include "FileFunc.nsh"
!include "mobile-coder-sandbox.nsh"

; 定义 customCheckAppRunning 会让 allowOnlyOneInstallerInstance.nsh 跳过它自己那段
; `!ifmacrondef customCheckAppRunning` 里的 getProcessInfo.nsh / Var pid —— 而
; _CHECK_APP_RUNNING 内部要用它们，所以这里必须自己补上。
!include "getProcessInfo.nsh"
Var pid
; MW_DELETE_DATA / MW_UN_CHK 只在卸载端使用，声明挪到下方 !ifdef BUILD_UNINSTALLER
; 块内 un.MwClickNext 函数体（Var /GLOBAL）：全局 Var 会在安装器段也分配一份，
; 纯卸载端变量即触发 makensis warning 6001（not referenced or never set），而
; electron-builder 默认以 -WX（警告即错误）跑 makensis，打包必挂（NSIS 官方模板
; uninstaller.nsh 的 isDeleteAppData 同款姿势）。

; 杀掉可执行文件位于 $INSTDIR 下的所有进程。限定到本安装目录，既不会误伤用户自己的
; node/python，也不会踩到并存的 UAT 包（默认安装目录 prod 是
; %LOCALAPPDATA%\Programs\CMCC\MobileWork，UAT 是 %LOCALAPPDATA%\Programs\CMCC\MobileWork-UAT
; —— prod 的名字是 UAT 名字的前缀，所以前缀必须补上路径分隔符再比，否则 prod 会连
; UAT 的进程一起杀）。
;
; 目录经进程环境传递，不拼进 PowerShell 源码；保留安装器及父进程链，避免原地卸载自杀。
; 清理失败保留诊断，实际文件替换仍由卸载器检查，不据此宣称文件已解除占用。
!macro KillInstallDirProcesses
  Push $1
  System::Call 'kernel32::GetCurrentProcessId() i.r1'
  System::Call 'kernel32::SetEnvironmentVariable(t "MOBILEWORK_INSTALL_CLEANUP_ROOT", t "$INSTDIR")'
  DetailPrint "正在关闭旧版本残留的后台进程..."
  nsExec::ExecToLog /TIMEOUT=60000 '"$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference=$\'Stop$\'; $$dir=[IO.Path]::GetFullPath($$env:MOBILEWORK_INSTALL_CLEANUP_ROOT); if ($$dir.TrimEnd([char]92) -eq [IO.Path]::GetPathRoot($$dir).TrimEnd([char]92)) { throw $\'Refusing drive root cleanup$\' }; $$root=$$dir.TrimEnd([char]92)+[char]92; $$processes=@(Get-CimInstance Win32_Process); $$owners=@($1); $$owner=$1; while ($$owner -gt 0) { $$parent=($$processes | Where-Object ProcessId -eq $$owner).ParentProcessId; if (-not $$parent -or $$owners -contains $$parent) { break }; $$owners+= $$parent; $$owner=$$parent }; $$processes | Where-Object { $$owners -notcontains $$_.ProcessId -and $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$root,[StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction Stop }"'
  Pop $0
  System::Call 'kernel32::SetEnvironmentVariable(t "MOBILEWORK_INSTALL_CLEANUP_ROOT", p 0)'
  Pop $1
  StrCmp $0 "0" +2 0
    DetailPrint "残留进程清理未完成 (exit $0)，继续安装。"
  ; 给句柄释放留一点时间，随后的 RMDir /r 才不会撞上 ERROR_SHARING_VIOLATION。
  Sleep 800
!macroend

!macro customCheckAppRunning
  !insertmacro _CHECK_APP_RUNNING
  !insertmacro KillInstallDirProcesses
!macroend

; customUnInit 也收进 !ifdef BUILD_UNINSTALLER：纯卸载器遍才需要初始化 MW_DELETE_DATA；
; 主安装器遍若仍定义它，模板 un.onInit 会展开这个「写」，而读方 customUnInstall 在
; ifdef 内缺席，变量变成只写不读，同样触发 6001。
!ifdef BUILD_UNINSTALLER
!macro customUnInit
  StrCpy $MW_DELETE_DATA "0"
!macroend
!endif

; 颜色与 apps/app/src/app/index.css 亮色 token 对齐（Gray1/Gray2/Gray6/error/surface）。
!define MW_UN_COLOR_GRAY1 0x121314
!define MW_UN_COLOR_GRAY2 0x383C40
!define MW_UN_COLOR_ERROR 0xE5616E
!define MW_UN_COLOR_SURFACE 0xFFFFFF
!ifndef SS_CENTER
  !define SS_CENTER 0x00000001
!endif
; NSIS 内部消息（exehead/api.h）：从自定义页按钮立刻退出向导。
; WM_NOTIFY_OUTER_NEXT = WM_USER+0x8；NOTIFY_BYE_BYE = 'x'。
!ifndef WM_NOTIFY_OUTER_NEXT
  !define WM_NOTIFY_OUTER_NEXT 0x408
!endif
!ifndef NOTIFY_BYE_BYE
  !define NOTIFY_BYE_BYE 0x78
!endif

!macro customUnWelcomePage
  UninstPage custom un.MwUninstallReminder
!macroend

!ifdef BUILD_UNINSTALLER
Function un.MwClickNext
  ; 卸载端专用变量在此声明（Var /GLOBAL，卸载器段内全局可见）：见文件头关于
  ; warning 6001 的说明。/GLOBAL 声明须先于所有使用它的 un 函数被编译。
  Var /GLOBAL MW_DELETE_DATA
  Var /GLOBAL MW_UN_CHK
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 1
  SendMessage $HWNDPARENT ${WM_COMMAND} 1 $0
FunctionEnd

Function un.MwOnThinkAgain
  ; 不在这里 Quit：OnClick 里的 Quit 只置 g_quit_flag，要等翻页才退出；
  ; 本页 SW_HIDE 了 Next/Cancel，用户看不到任何变化。BYE_BYE 让外层直接收摊。
  StrCpy $MW_DELETE_DATA "0"
  SendMessage $HWNDPARENT ${WM_NOTIFY_OUTER_NEXT} ${NOTIFY_BYE_BYE} 0
FunctionEnd

Function un.MwOnConfirm
  ${NSD_GetState} $MW_UN_CHK $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $MW_DELETE_DATA "1"
  ${Else}
    StrCpy $MW_DELETE_DATA "0"
  ${EndIf}
  Call un.MwClickNext
FunctionEnd

Function un.MwRestoreUninstNav
  GetDlgItem $1 $HWNDPARENT 1
  ShowWindow $1 ${SW_SHOW}
  EnableWindow $1 1
  GetDlgItem $1 $HWNDPARENT 2
  ShowWindow $1 ${SW_SHOW}
  EnableWindow $1 1
  GetDlgItem $1 $HWNDPARENT 3
  ShowWindow $1 ${SW_SHOW}
  EnableWindow $1 1
  ; SC_CLOSE=0xF060；Cancel 隐藏后标题栏 X 可能被灰掉，完成页要重新点得了。
  System::Call 'user32::GetSystemMenu(i$HWNDPARENT, i0) i.r0'
  System::Call 'user32::EnableMenuItem(i r0, i 0xF060, i 0)'
FunctionEnd

Function un.MwUninstallReminder
  ; 覆盖升级时 electron-builder 以 `/S /KEEP_APP_DATA --updated _?=...` 调用旧卸载器
  ; （app-builder-lib installUtil.nsh）。原 ${isUpdated} 走 StdUtils 插件，但其插件
  ; 目录注册行与本文件的 include 行在 CI 冷缓存下的先后顺序不定（注册行等下载、
  ; include 行等本地 stat），makensis 编译到此行时插件可能尚未注册而中止。改用
  ; FileFunc 原生解析检测同一个 --updated 参数，语义等价且不依赖插件。
  ClearErrors
  ${un.GetParameters} $0
  ${un.GetOptions} $0 "--updated" $1
  ${IfNot} ${Errors}
    Abort
  ${EndIf}

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  SetCtlColors $0 ${MW_UN_COLOR_GRAY1} ${MW_UN_COLOR_SURFACE}

  GetDlgItem $1 $HWNDPARENT 1
  ShowWindow $1 ${SW_HIDE}
  GetDlgItem $1 $HWNDPARENT 2
  ShowWindow $1 ${SW_HIDE}
  GetDlgItem $1 $HWNDPARENT 3
  ShowWindow $1 ${SW_HIDE}

  ${NSD_CreateLabel} 8u 4u -8u 16u "卸载提醒"
  Pop $1
  ${NSD_AddStyle} $1 ${SS_CENTER}
  CreateFont $2 "Microsoft YaHei UI" 13 600
  SendMessage $1 ${WM_SETFONT} $2 1
  SetCtlColors $1 ${MW_UN_COLOR_GRAY1} ${MW_UN_COLOR_SURFACE}

!ifdef MW_CODER_SANDBOX_ENABLED
  ${NSD_CreateLabel} 8u 28u -8u 32u "卸载将同时移除系统沙箱；检测到其他已注册版本时会保留。共享此沙箱的其他使用者可能受影响。用户数据默认保留。"
!else
  ${NSD_CreateLabel} 8u 28u -8u 32u "执行卸载操作只会移除软件安装程序，您产生的任务产物、个人配置等用户数据不会随同卸载被删除"
!endif
  Pop $1
  CreateFont $2 "Microsoft YaHei UI" 10 400
  SendMessage $1 ${WM_SETFONT} $2 1
  SetCtlColors $1 ${MW_UN_COLOR_GRAY2} ${MW_UN_COLOR_SURFACE}

  ; 勾选行紧跟两行说明：原先按 48u 说明框底边落在 84u，实际文案只占约两行，中间空一截。
  ${NSD_CreateCheckbox} 8u 70u -8u 24u "同时删除全部本地用户数据（删除后不可恢复）"
  Pop $MW_UN_CHK
  ${NSD_SetState} $MW_UN_CHK ${BST_UNCHECKED}
  SendMessage $MW_UN_CHK ${WM_SETFONT} $2 1
  SetCtlColors $MW_UN_CHK ${MW_UN_COLOR_GRAY2} ${MW_UN_COLOR_SURFACE}

  ; 按钮靠内容区底部，比贴底的 120u 上移 16u，与页脚分割线留出间隔。
  ${NSD_CreateButton} 28u 104u 84u 20u "再想想"
  Pop $1
  System::Call 'uxtheme::SetWindowTheme(i$1, w"", w"")'
  SetCtlColors $1 ${MW_UN_COLOR_GRAY2} ${MW_UN_COLOR_SURFACE}
  ${NSD_OnClick} $1 un.MwOnThinkAgain

  ${NSD_CreateButton} 124u 104u 84u 20u "确认卸载"
  Pop $1
  System::Call 'uxtheme::SetWindowTheme(i$1, w"", w"")'
  SetCtlColors $1 ${MW_UN_COLOR_SURFACE} ${MW_UN_COLOR_ERROR}
  ${NSD_OnClick} $1 un.MwOnConfirm

  nsDialogs::Show
  Call un.MwRestoreUninstNav
FunctionEnd
!endif

; 安装期不解压任何归档，组件与资源压缩包随包落盘，由首次运行解到用户数据目录。

!macro customInstall
  ; 安装期不做任何归档解压：组件与资源压缩包随包落盘，由首次运行解到用户数据目录的
  ; 组件目录（见 electron/runtime.mjs 的 ensurePackaged*Archives）。
  ; 这条约束是为多平台一致：macOS 整体签名后不能再改包内结构，deb/rpm 由包管理器
  ; 逐文件校验，两者都无法在安装期解压，所以统一放到运行期。
  ; 唯一例外是系统级沙箱：它必须由安装器提权调用供方安装器，不能留到首次运行。
  !insertmacro InstallMobileCoderSandbox
  ; 通知 shell「文件关联/图标已变更」，让资源管理器丢弃旧的图标缓存条目。
  ; SHCNE_ASSOCCHANGED = 0x08000000，SHCNF_IDLIST = 0x0000。
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
  ; 进一步重建当前用户的图标缓存(升级换图标时桌面快捷方式旧图标残留的兜底)。
  ; 静默更新(/S)时也执行——ie4uinit 本身无界面，不会打断无人值守升级。
  ExecWait '"$SYSDIR\ie4uinit.exe" -show'
!macroend

; 在用户确认卸载后、应用载荷删除前执行；覆盖升级由沙箱宏跳过。
!macro customBeforeUnInstall
  !insertmacro UninstallMobileCoderSandbox
!macroend

!macro customUnInstall
  ; 静默卸载（/S）与覆盖升级不经过欢迎页，默认保留配置。
  IfSilent mw_keep_data
  StrCmp $MW_DELETE_DATA "1" 0 mw_keep_data

  DetailPrint "正在删除 ${PRODUCT_NAME} 配置与数据..."
  ; 仅本环境身份对应的路径，避免卸 UAT 清掉 prod 的共享残留。
  RMDir /r "$PROFILE\${MW_WORKSPACE_DIR}"
  RMDir /r "$PROFILE\${MW_DATA_DIR}"
  ; 历史 Electron userData 兜底（早期版本曾用 %APPDATA%\<appId>；现 userData 在
  ; %USERPROFILE%\<MW_DATA_DIR>\electron 下，由上一行清理）。
  RMDir /r "$APPDATA\${MW_APP_ID}"
  DetailPrint "配置与数据已删除。"

  mw_keep_data:

  ; 默认安装在 <程序目录>\${MW_INSTALL_PARENT}\<应用目录>，模板已删除应用目录，这里顺带
  ; 移除空的父目录。RMDir 不带 /r，父目录里还有别的内容时不动；自定义路径不匹配，不处理。
  ; 逐段比对末两级目录，不用字符串尾部截取：NSIS 没有编译期 !strlen（只有运行期 StrLen），
  ; 截取长度必须能编译期求值，写错会在生成卸载器时直接让 makensis 失败。
  Push $0
  Push $1
  Push $2
  ${un.GetFileName} "$INSTDIR" $0
  ${un.GetParent} "$INSTDIR" $1
  ${un.GetFileName} "$1" $2
  StrCmp $0 "${APP_FILENAME}" 0 mw_keep_install_parent
  StrCmp $2 "${MW_INSTALL_PARENT}" 0 mw_keep_install_parent
    RMDir "$1"
  mw_keep_install_parent:
  Pop $2
  Pop $1
  Pop $0
!macroend
