; 供方沙箱是全局服务/驱动。只由安装器调用已签名的供方安装器提权，应用不模拟驱动安装。
!include "installer-sandbox.nsh"

; $2 为参数，$3 为供方安装器，$4 为工作目录；安装与卸载共用同一提权/等待合同。
!macro RunMobileCoderSandboxInstaller OPERATION
  System::Alloc 60
  Pop $1
  System::Call '*$1(i 60, i 0x140, p $HWNDPARENT, t "runas", t r3, t r2, t r4, i 0, p 0, p 0, p 0, p 0, i 0, p 0, p 0)'
  System::Call 'shell32::ShellExecuteExW(p r1) i.r0'
  ${If} $0 == 0
    System::Call 'kernel32::GetLastError() i.r0'
    System::Free $1
    Abort "沙箱组件管理员授权被取消或启动失败，操作未完成（系统错误 $0）。"
  ${EndIf}
  IntOp $2 $1 + 56
  System::Call '*$2(p.r3)'
  System::Free $1
  System::Call 'kernel32::WaitForSingleObject(p r3, i -1) i.r0'
  System::Call 'kernel32::GetExitCodeProcess(p r3, *i.r4) i.r1'
  System::Call 'kernel32::CloseHandle(p r3)'
  ${If} $0 != 0
  ${OrIf} $1 == 0
    Abort "无法确认沙箱${OPERATION}程序的执行结果，请保留应用文件并检查安装日志。"
  ${EndIf}
  ${If} $4 == 18
    Abort "沙箱${OPERATION}程序返回 exit 18，操作未完成。请检查供方安装位置与日志，应用文件已保留。"
  ${ElseIf} $4 == 9
    !if "${OPERATION}" == "卸载"
      ; 交由卸载入口核对服务、驱动和进程；文件残留不等于沙箱仍在运行。
      DetailPrint "供方报告沙箱文件清理不完整（exit 9），正在复核活动组件..."
    !else
      Abort "沙箱安装文件复制失败（exit 9），请检查安装目录权限、占用及供方日志。"
    !endif
  ${ElseIf} $4 != 0
    Abort "系统沙箱${OPERATION}失败，操作未完成（exit $4）。"
  ${EndIf}
!macroend

!macro InstallMobileCoderSandbox
!ifdef MW_CODER_SANDBOX_ENABLED
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  IfFileExists "$INSTDIR\resources\mobile-coder-sandbox\win32-x64\sandbox\${MW_SANDBOX_PRODUCT}Install.exe" +2 0
    Abort "沙箱安装资源缺失，安装未完成。"
  DetailPrint "正在部署系统沙箱服务（需要管理员授权）..."
  nsExec::ExecToLog '"$SYSDIR\sc.exe" query ${MW_SANDBOX_DRIVER}'
  Pop $0
  StrCmp $0 "0" mw_sandbox_update
  StrCmp $0 "1060" mw_sandbox_install
    Abort "无法查询系统沙箱服务，安装未完成（exit $0）。"
  mw_sandbox_update:
    StrCpy $0 "update"
    Goto mw_sandbox_run
  mw_sandbox_install:
    StrCpy $0 "install"
  mw_sandbox_run:
  StrCpy $2 "$0 --source $\"$INSTDIR\resources\mobile-coder-sandbox\win32-x64\sandbox$\" --silent"
  StrCpy $3 "$INSTDIR\resources\mobile-coder-sandbox\win32-x64\sandbox\${MW_SANDBOX_PRODUCT}Install.exe"
  StrCpy $4 "$INSTDIR\resources\mobile-coder-sandbox\win32-x64\sandbox"
  ; Unicode NSIS 的 TCHAR 参数必须匹配显式 W API；当前安装器为 32 位，结构含 15 个字段。
  !insertmacro RunMobileCoderSandboxInstaller "安装"
  DetailPrint "沙箱供方安装器已完成；实际保护状态由应用连接服务并校验。"
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!endif
!macroend

!ifdef BUILD_UNINSTALLER
!ifdef MW_CODER_SANDBOX_ENABLED
; 返回 1 仅表示当前产品的服务、驱动和进程均不存在；查询失败不能当作已移除。
Function un.IsMobileCoderSandboxRemoved
  Push $0
  nsExec::ExecToLog '"$SYSDIR\sc.exe" query ${MW_SANDBOX_PRODUCT}'
  Pop $0
  StrCmp $0 "1060" 0 mw_sandbox_present
  nsExec::ExecToLog '"$SYSDIR\sc.exe" query ${MW_SANDBOX_DRIVER}'
  Pop $0
  StrCmp $0 "1060" 0 mw_sandbox_present
  nsExec::ExecToLog /TIMEOUT=15000 '"$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$ErrorActionPreference=$\'Stop$\'; if (Get-CimInstance Win32_Process | Where-Object { $$_.Name -in @($\'${MW_SANDBOX_PRODUCT}.exe$\', $\'${MW_SANDBOX_PRODUCT}Monitor.exe$\') }) { exit 1 }"'
  Pop $0
  StrCmp $0 "0" 0 mw_sandbox_present
  StrCpy $0 1
  Goto mw_sandbox_presence_done
  mw_sandbox_present:
  StrCpy $0 0
  mw_sandbox_presence_done:
  Exch $0
FunctionEnd

!define /ifndef MW_UNINSTALL_SCAN_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall"
!macro ScanOtherMobileWork HIVE VIEW PREFIX
  SetRegView ${VIEW}
  StrCpy $0 0
  mw_scan_${HIVE}_${VIEW}:
    ClearErrors
    EnumRegKey $1 ${HIVE} "${PREFIX}${MW_UNINSTALL_SCAN_KEY}" $0
    IfErrors mw_scan_${HIVE}_${VIEW}_done
    StrCmp $1 "" mw_scan_${HIVE}_${VIEW}_done
    IntOp $0 $0 + 1
    ReadRegStr $2 ${HIVE} "${PREFIX}${MW_UNINSTALL_SCAN_KEY}\$1" "DisplayName"
    ; 生产与 UAT 使用独立服务，仅同环境其他安装阻止卸载。
    StrCmp $2 "${MW_SANDBOX_APP_NAME}" 0 mw_scan_${HIVE}_${VIEW}
    ReadRegStr $3 ${HIVE} "${PREFIX}Software\$1" "InstallLocation"
    StrCmp $3 "$INSTDIR" mw_scan_${HIVE}_${VIEW}
    ; 未知安装位置也保留共享组件，不猜测该记录是否仍有消费者。
    StrCpy $R0 1
    Goto mw_scan_${HIVE}_${VIEW}
  mw_scan_${HIVE}_${VIEW}_done:
!macroend

Function un.HasOtherMobileWork
  Push $R0
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  StrCpy $R0 0
  !insertmacro ScanOtherMobileWork HKCU 64 ""
  !insertmacro ScanOtherMobileWork HKLM 64 ""
  !insertmacro ScanOtherMobileWork HKCU 32 ""
  !insertmacro ScanOtherMobileWork HKLM 32 ""
  StrCpy $5 0
  mw_scan_users:
    ClearErrors
    EnumRegKey $4 HKU "" $5
    IfErrors mw_scan_users_done
    StrCmp $4 "" mw_scan_users_done
    IntOp $5 $5 + 1
    !insertmacro ScanOtherMobileWork HKU 64 "$4\"
    !insertmacro ScanOtherMobileWork HKU 32 "$4\"
    Goto mw_scan_users
  mw_scan_users_done:
  SetRegView 64
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  Exch $R0
FunctionEnd
!endif
!endif

!macro UninstallMobileCoderSandbox
!ifdef MW_CODER_SANDBOX_ENABLED
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  ClearErrors
  ${un.GetParameters} $0
  ${un.GetOptions} $0 "--updated" $1
  ${IfNot} ${Errors}
    Goto mw_sandbox_uninstall_done
  ${EndIf}
  Call un.HasOtherMobileWork
  Pop $0
  ${If} $0 != 0
    DetailPrint "检测到其他应用安装，保留共享沙箱组件。"
    IfSilent mw_sandbox_uninstall_done
    MessageBox MB_OK|MB_ICONINFORMATION "检测到其他应用安装，本次保留共享沙箱组件。"
    Goto mw_sandbox_uninstall_done
  ${EndIf}
  Call un.IsMobileCoderSandboxRemoved
  Pop $0
  ${If} $0 == 1
    DetailPrint "未检测到当前产品的沙箱服务、驱动及进程，继续卸载客户端。"
    Goto mw_sandbox_uninstall_done
  ${EndIf}
  StrCpy $4 "$INSTDIR\resources\mobile-coder-sandbox\win32-x64\sandbox"
  StrCpy $3 "$4\${MW_SANDBOX_PRODUCT}Install.exe"
  IfFileExists "$3" +2 0
    Abort "沙箱卸载资源缺失，已保留应用文件；请修复安装后重试。"
  StrCpy $2 "uninstall --silent"
  DetailPrint "正在移除系统沙箱服务和驱动（需要管理员授权）..."
  !insertmacro RunMobileCoderSandboxInstaller "卸载"
  Call un.IsMobileCoderSandboxRemoved
  Pop $0
  StrCmp $0 "1" +2 0
    Abort "沙箱服务、驱动或后台进程仍存在，或无法确认已移除（供方退出码 $4）；已保留应用文件，请检查供方卸载日志。"
  ${If} $4 == 9
    DetailPrint "沙箱活动组件已移除，但仍有文件残留；继续卸载客户端。建议重启后检查供方日志。"
    IfSilent mw_sandbox_uninstall_done
    MessageBox MB_OK|MB_ICONINFORMATION "沙箱服务、驱动和后台进程已移除，但部分文件未能删除。客户端将继续卸载；建议重启后检查供方日志中的残留目录。"
    Goto mw_sandbox_uninstall_done
  ${EndIf}
  DetailPrint "供方沙箱卸载已完成。"
  mw_sandbox_uninstall_done:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!endif
!macroend
