"""解析器外围的文档诊断与恢复，不修改调用者的原始文件。

model 定义配置、精简报告和内部记录；handler 负责分类、注册和调度；
office 负责包检查与 DOCX 图片修复。对外常用类型由 document_parser 统一导出。
"""
