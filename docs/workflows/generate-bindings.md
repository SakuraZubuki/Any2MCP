# 限定推断时每个参数可以接收的字段

如果两个参数都是字符串，单靠类型无法分辨书名和排版样式。生成项目可以用 `bindings` 为每个工具参数、每个公开结果分别列出允许的字段。推断与消歧都在调用工具前按相同规则筛选连线。省略整个 `bindings` 时，原有项目沿用原来的推断方式。

## 图书标签示例

以下项目假设目录中已有[本机图书馆服务](../../examples/rpc/service.mjs)的 `lookupBook` 和 `formatTitle` 工具，且操作员已分别批准本机来源和两个方法。书名只能来自查书结果，样式只能来自任务输入，公开的馆号直接取自查书结果。

```json
{
  "version": 1,
  "name": "libraryLabel",
  "sources": [
    { "kind": "catalog", "name": "lookupBook", "from": ["input.code"] },
    {
      "kind": "catalog",
      "name": "formatTitle",
      "from": ["lookupBook.title", "input.style"]
    }
  ],
  "bindings": {
    "arguments": {
      "lookupBook": { "code": ["input.code"] },
      "formatTitle": {
        "title": ["lookupBook.title"],
        "style": ["input.style"]
      }
    },
    "outputs": {
      "label": ["formatTitle.formatted"],
      "section": ["lookupBook.hall"]
    }
  },
  "examples": [
    {
      "input": { "code": "001", "style": "book" },
      "output": { "label": "《长河》", "section": "H-10" }
    },
    {
      "input": { "code": "002", "style": "plain" },
      "output": { "label": "海风", "section": "H-20" }
    },
    {
      "input": { "code": "003", "style": "book" },
      "output": { "label": "《远山》", "section": "H-30" }
    }
  ],
  "maxSteps": 2,
  "maxCalls": 4
}
```

[专项测试](../../test/generate-bindings.test.mjs)会创建本机服务，通过内嵌的 OpenRPC 文档生成等价工具，记录训练时的真实请求，并用独立 MCP 客户端查询第四本书。在项目根目录运行即可复现。

```sh
npm run build
node --test test/generate-bindings.test.mjs
```

## 约束与边界

- 只支持显式的 `sources` 数组。每个来源都必须出现在 `bindings.arguments` 中，逐项列出工具的所有必填参数。每个公开结果都必须出现在 `bindings.outputs` 中。空策略、空参数表、空列表、重复引用、遗漏或多写的参数和未知字段会导致失败。此模式不支持零参数或带可选参数的工具。
- 每个列表可列出 1 至 64 个不同的字段。参数可以引用 `input.字段` 或先前工具的 `工具名.字段`，公开结果只能引用工具字段。已有的 `from` 与每个参数的列表取交集。交集为空时停止，声明中的错误引用即使被 `from` 排除也会被核查。所有任务输入都必须有获准的去向。
- 绑定模式不会尝试枚举常量。即使工具接受固定的样式枚举，也需要提供一个实际获准的字段。多个合法连线同样符合样例时，仍然保留歧义。探测输入只能沿着已符合约束的图执行。
- 重复调用按工具名共享规则。例如设置 `maxUsesPerTool` 为 2 后，可用 `["input.child", "ancestry.value"]` 允许第二次查询使用上次的结果。`call1` 等工作流步骤编号不会自动成为来源名。只凭这组规则不能区分同一工具的第几次调用，部署后的图会记录实际使用的步骤。
- 绑定不授予任何执行权限。内嵌来源学习仍按其自身授权和独立样例运行。完成来源准备后，推断会核对实时 MCP 目录，在首个工具调用前拒绝不匹配的声明。即使目录工具已获授权，无法沿允许的连线到达任何公开结果的工具也不会收到训练输入。
- `refresh` 先核对已打包工具的参数、所用字段及每次调用的实际连线，当前规则若不再允许原图就停止复验。已被丢弃的候选工具不会因此被重新启用。保留的项目证据含样例，应按原有方式私下保管。
