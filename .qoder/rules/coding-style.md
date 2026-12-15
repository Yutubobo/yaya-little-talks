# Coding Style Rules

- Python 类型注解必须完整，函数签名标注输入输出类型。
- 每个新模块顶部写一行 docstring，说明“它不负责什么”比“它负责什么”更重要。
- 不引入 LangChain 等重型框架；只用 `chromadb`、`requests` 和标准库，保持依赖最小（阶段 1.3 明确要求的 `sentence-transformers` 多语言 embedding 除外）。
- 所有配置从环境变量或 `config/` 下的 JSON 读取，不硬编码 API Key 和文件路径。
- 写完后必须附带一个可运行的 smoke test，哪怕是 `if __name__ == "__main__"` 里的几行调用。
