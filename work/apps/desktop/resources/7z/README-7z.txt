7-Zip 独立解压程序，随包用于运行期解压组件与资源归档（.7z / LZMA2）。

文件：7zr.exe（7-Zip (r) 26.04，官方 "7-Zip Extra" 的独立控制台版）
许可：Public domain（7-Zip 作者声明）
下载：https://www.7-zip.org/a/7zr.exe
为什么用它：7zip 完整安装目录里的 7z.exe 依赖同目录 7z.dll，单独拷出来无法解包
（实测报 Can't open as archive，退出码 2）；7zr.exe 自包含，只支持 7z 格式，正好覆盖本项目。
放置：resources/7z/7zr.exe。arm64 平台同样可用（x86 程序在 ARM64 Windows 上通过仿真运行）。