# 安装与分发

1. 在独立构建目录完成技能；目录名、frontmatter `name` 与默认提示中的 ID 一致。
2. 检查展示元数据、全部资源、文件路径和敏感内容，实际运行必要测试。
3. 从明确的 `MOBILEWORK_SKILLS_DIR` 获取安装根，不猜测用户目录。
4. 新建遇到同名目标时不覆盖。已有明确更新授权时使用 `--update`，否则说明冲突；不要重复询问已确认的更新决定。
5. 更新前保留恢复副本并记录摘要，写入前核对目标未并发变化；用完整候选替换，避免旧文件残留。
6. 安装后重新校验目标目录、展示文件、图标及文件摘要，再报告成功。

```bash
python3 -m scripts.install_skill /absolute/build/material-checker --update
python3 -m scripts.quick_validate /absolute/installed/material-checker
python3 -m scripts.package_skill /absolute/installed/material-checker /absolute/dist
```

`.skill` 是 ZIP 格式。根目录的 `LICENSE.txt`、`LICENSE.zh-CN.txt` 可原字节分发，仍须通过同一文件与内容安全扫描。包中至少包含正文、展示元数据、所引用的图标、脚本与参考文件；本创建器还分发唯一版本化定义 `evals/evals.json`，使安装后的合成输入生成器可用。其他 `evals` 运行产物与 `tests` 不进入包；运行时缓存、测试结果、环境文件和认证配置同样排除。包生成前检查完整源树，即使某文件不会被打包，也不能默默忽略源树中的风险。

失败时保留可恢复的原目录，报告实际状态和需要处理的相对位置。授权来自当前用户请求与宿主权限，本文不授权覆盖任何现有安装；用户已明确授权同一目标的更新时无需重复确认。不要把任何历史任务的安装位置作为默认安装根。

安装锁从取得后即进入清理范围；初始化或暂存失败不得使目标持续被本次锁占用。替换失败应核对目标与备份的实际状态，读回失败不得报告安装成功。备份保留不等于已自动回滚；只清理本次能确认归属的空暂存目录，不递归删除未知内容。

最终读回失败返回 `target-installed-unverified`：目标已写入，但内容尚未验收。更新时附 `backup-retained` 和安装根下的相对备份位置；新建时返回 `no-previous-version`，不会声称存在旧版备份。核对目标与备份后再恢复或重试，不依据错误名称推断已经自动回滚。
