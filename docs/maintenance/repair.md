# 用复现样例修复网页读取工具

当同一个本地软件改了表头或按钮文案，原来的查表、搜索工具可能停止工作。`repair` 使用已有清单和一组已知正确的输入输出复现故障。通过复验后，它把新的页面定位信息写入一份独立的完整候选目录。原有 MCP 工具名、参数和输出字段保持不变。

## 运行一次本地实验

在已安装依赖且可以运行 Chrome 的仓库中执行以下命令。

```sh
npm run build
node examples/repair/demo.mjs
```

[演示程序](../../examples/repair/demo.mjs) 会在 `127.0.0.1` 的临时端口启动一个[虚构展馆](../../examples/repair/gallery.mjs)。它先从原页面学习 `lookup_work` 和 `find_works`，随后在同一地址更换页面文案。例如表头 `Code` 变为 `Catalogue number`，检索按钮 `Find` 变为 `Show results`。演示调用真实 CLI，分别复验三组样例，最后关闭本地站点。

终端会打印复查摘要和可直接执行的 `diff` 命令。目录 `.any2mcp/gallery-*/` 包含原始清单 `current/`、复现请求 `cases.json` 和候选清单 `candidate/`。该次实验应出现两项需审核的界面变化。关闭站点后仍能离线比较清单。再次运行实验会使用新目录和新端口。

## 复查自己的本地页面

请求文件只列出本次要复查的工具。每个工具必须提供原清单的完整入口 URL 和 3 至 6 组独立样例。下面假设工具所在的本地服务仍在 `http://127.0.0.1:4310`，原始字段为 `code`、`title` 和 `room`。

```json
{
  "tools": [
    {
      "name": "lookup_work",
      "url": "http://127.0.0.1:4310/collection",
      "examples": [
        {
          "input": { "code": "R-17" },
          "output": { "code": "R-17", "title": "Moonlit Bay", "room": "East Wing" }
        },
        {
          "input": { "code": "R-25" },
          "output": { "code": "R-25", "title": "Spring Letter", "room": "North Hall" }
        },
        {
          "input": { "code": "R-53" },
          "output": { "code": "R-53", "title": "Amber Lake", "room": "West Court" }
        }
      ]
    }
  ]
}
```

```sh
node dist/cli.js repair cases.json --tools current --out candidate \
  --allow-origin http://127.0.0.1:4310 --only lookup_work
node dist/cli.js diff candidate --tools current
```

- 最多同时复查 8 个工具。每个工具都需由 `--only` 指定，并且其精确来源需在 `--allow-origin` 中。两个选项均可重复。只支持已有的 `table` 和 `search` 基础工具，禁止写入授权。
- 样例应来自已确认正确的业务结果。查表必须提供包含主键在内的全部输出。搜索应原样保存 MCP 返回的完整 `output`，包括字符串 `count`、序列化 JSON 数组字符串 `rows` 和每个快捷字段。仅有一个结果时填入各字段，零个或多个结果时填空字符串。演示中生成的 `cases.json` 包含两种工具的样例。
- 最后一条样例只用于独立复验。前面的样例至少要覆盖两种可区分的结果，并有至少两组非空匹配。为便于验证改名后的字段，给每个改名字段提供至少两个不同的非空值。例如两个位置列一直都填同一地点时，程序无法判断是否调换过列。
- `--out` 必须是新目录，父目录需存在，且目标必须位于原清单目录之外。只要一项失败，整个批次都不会生成候选。未要求复查的条目按原清单保留，复查器不会调用它们。

## 允许修复的内容

| 工具 | 可以调整 | 必须保持一致 |
| --- | --- | --- |
| `table` | 表格标题 `caption`、页面可见表头 `headings` | 入口、主键、列数、列顺序、公开的 `columns`、`inputs` 和 `outputs` |
| `search` | 同上，另可调整表单可访问名称 `form`、输入标签 `labels`、按钮文案 `button` | 入口、原生 GET 提交地址、字段名和顺序、输入类型、长度、必填状态、列数和顺序、公开输入输出 |

复查器先调用原读取器。若其正常返回但值不匹配，会直接报告错值。只有能复现界面定位失效时才会提出修改。观察阶段保持页面脚本关闭，仅访问已声明的本地页面及允许的同源样式。搜索提交前还会核对原始表单目标和所有输入约束，提交的查询只使用原字段名和复现输入。

新表头独立存放在 `headings` 中，因此界面上的 `Catalogue number` 仍可通过 MCP 的 `code` 读取。每个更名字段在训练样例中的值序列都要能与其他字段区分。程序会拒绝同名表头、可能错位的旧表头、多个无法唯一定位的表格或表单。随后标准读取器会在独立浏览器上下文中逐条回放，包括最后一条保留样例，完整结果必须与预期相符。有限样例无法证明所有业务含义，仍需审核新文案和用例覆盖。

## 结果与后续审核

报告中的 `diagnosis` 记录原读取器的失效类型，`changes` 仅显示改动类别、数量或布尔标记，`training`、`heldOut` 和 `verified` 给出复验数量。报告不包含页面文案、输入或业务结果。候选清单只保存运行所需的界面声明，不附带样例。原请求文件仍含完整数据，建议使用非敏感的测试记录。

| 报错 | 建议检查 |
| --- | --- |
| `REPAIR_AUTHORIZATION`、`REPAIR_TARGET_CHANGED` | 核对工具范围、来源、入口或 GET 目标。迁移到新目标时需重新学习 |
| `REPAIR_INCOMPLETE_EVIDENCE`、`REPAIR_AMBIGUOUS` | 检查完整输出、可区分的训练值和可见页面元素的唯一性 |
| `REPAIR_FIELD_MOVED`、`REPAIR_STRUCTURE_CHANGED` | 检查是否改了列顺序、列数或输入约束 |
| `REPAIR_VALUE_MISMATCH`、`REPAIR_REPLAY_FAILED` | 复核业务数据、保留样例和页面稳定性 |
| `REPAIR_NOT_NEEDED` | 所选工具均能按原清单读取，无须生成候选 |

审核 `diff` 后，可用现有 `promote` 命令另行生成带回滚目录的版本。复查过程不会发布、改写原目录或自动授予权限。真实页面、MCP 回放和拒绝路径见[集成测试](../../test/repair.test.mjs)，可运行 `npm run build` 和 `node --test test/repair.test.mjs`。
