# 发布前的只读回归校验

工具更新后，名字和返回类型可能都没变，结果却变了。例如去重后本应得到两行，应用仍成功返回字符串，却给出原始行数 `"3"`。`verify` 通过 MCP 实际调用候选工具或已发布的只读工作流，再逐字段对照你提供的预期值。仅当全部样例通过时退出码为 0。校验本身不会发布或更新工具。

## 复现本机示例

在仓库根目录运行。需要本机可用的 `sort`、`wc` 和一个全新的候选目录。已有候选目录时跳过 `learn-packs`，将路径换成自己的目录。

```sh
npm run build
candidate="$(mktemp -d)"
node dist/cli.js learn-packs --tools "$candidate"

node dist/cli.js verify examples/verification/local-tools.json \
  --tools "$candidate" --allow-pack sort --allow-pack wc

node dist/cli.js verify examples/verification/line-review.json \
  --tools "$candidate" --allow-pack sort --allow-pack wc \
  --workflow examples/workflows/line-review.json
```

[第一套样例](../../examples/verification/local-tools.json)检查去重、没有末尾换行符时的行数和中文的 UTF-8 字节数。预期通过 3 项。[第二套样例](../../examples/verification/line-review.json)检查[只读工作流](../../examples/workflows/line-review.json)去重后的两项计数。启用 `--workflow` 后客户端只看到 `line_review`。把第一套样例用于这个目录和相同的工作流参数，预检会显示 `unavailable`，执行次数为 0。

## 如何编写样例

将以下内容存为工具目录外的 JSON 文件。使用你已独立确认的稳定结果，避免把待验证应用的当前输出直接当作基准。

```json
{
  "version": 1,
  "cases": [
    {
      "name": "去重后的计数",
      "tool": "line_review",
      "input": { "text": "z\na\nz\n" },
      "expected": { "uniqueLines": "2", "utf8Bytes": "4" }
    }
  ]
}
```

- 每套 1 至 128 项。每项都需要唯一的 `name`、公开的 MCP 工具名 `tool`、完整的 `input` 和非空的 `expected`。各层多余字段都会被拒绝。
- 输入和预期输出均为最多 64 个字段的扁平对象。字段名使用 Any2MCP 标识符，值为字符串、有限数字或布尔值。每个字符串最多 65,536 个 UTF-16 码元。工具本身可施加更小的上限。
- 使用[工作流](../workflows/workflows.md)相同的契约检查，涵盖必填项、类型、枚举、数值范围和字符串长度。不支持的契约会使预检失败。比较结构化输出时不做类型转换、去空格或换行归一化。可选字段的出现和缺失也会参与比较。

## 如何读取报告

将示例中的 `uniqueLines` 改为 `"3"` 后，命令会以非零码退出。报告仅标明第 1 项的 `uniqueLines` 有差异。

```json
{
  "ok": false,
  "status": "failed",
  "summary": { "total": 1, "executed": 1, "passed": 0, "failed": 1, "skipped": 0 },
  "cases": [{ "index": 1, "status": "mismatch", "fields": ["uniqueLines"] }]
}
```

`index` 从 1 开始，对应套件中原始顺序。`executed` 是调用尝试次数。预检被拒的样例计入 `failed`，其他未执行的样例计入 `skipped`。套件结构无效时返回 `invalid-suite`，无逐项报告。文件不可读或 JSON 语法错误时，CLI 报 `INVALID_SUITE_FILE` 并以非零码退出。

| 阶段       | 状态                                        | 处理方式                                                                                                              |
| ---------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 获取目录   | `catalog-unavailable`                       | 连接异常、重复工具名、分页循环、超过 64 页或 2,048 个工具时停止。                                                     |
| 整批预检   | `preflight-failed`                          | 检查 `unavailable`、`not-read-only`、`unsupported-schema`、`invalid-input` 或 `invalid-expected` 的样例，整批不执行。 |
| 调用前复查 | `catalog-changed`                           | 当前目标被撤销或描述改变，停止余下调用。                                                                              |
| 顺序执行   | `call-failed`、`invalid-output`、`mismatch` | 分别表示调用或 SDK 校验失败、结构化结果违反契约、有效结果与基准不同。记录后继续下一项，不重试。                       |
| 全部通过   | `passed`                                    | 每一项的结构化输出都符合预期。                                                                                        |

## 权限和数据边界

- 校验器只使用已授权目录。可用 `--only` 进一步限制底层工具。要求目标明确声明只读，拒绝破坏性标记。即使提供 `--allow-write`，直接写入和含写入步骤的工作流都会被阻止。
- 使用可信的本地服务。MCP 注解依赖服务端如实声明，调用前的目录复查与实际执行也没有事务锁。只读请求仍会把样例传给对应应用。
- 报告省略样例名、工具名、输入、输出和原始异常，仅返回状态、计数、序号及有差异的契约字段名。套件文件仍含原始数据，请用专用测试数据。应用自己的日志由应用管理。
- 应用代码可调用 `verifySuite(client, suite)`，传入已连接的官方 SDK `Client`。发布流程以顶层 `ok` 或 CLI 退出码判断是否继续。校验仅覆盖给出的样例，无法保证未测试分支的行为。
