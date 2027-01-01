# 用同一组示范生成 MCP 工具

假设你知道几个货号对应的字段名，另有一份文件、一个网页版目录和一份 API 文档。给出几组示范，Any2MCP 会在已批准的范围内寻找能复现它们的操作。调用者只看到 `product_field(sku)`。列号、表格结构、操作 ID 和跨工具传值分别由生成的能力与流程保存。

如果尚不知道软件顺序或交接值，可以从[起点和终点自动寻找流程](discover.md)。下文适合已知软件顺序、需要多个输出或多个流程共同核验的任务。

## 打开本机示范窗口

在仓库根目录执行以下命令。需要 Node.js 20.19 以上、npm 和 Chrome 或 Playwright Chromium。输出目录必须是新路径。

```sh
npm ci --ignore-scripts
npm run build
node examples/labels/desk.mjs --out .any2mcp/lesson
```

1. 确认右侧的来源。默认启动本机合成示例。四组输入已填好，可以直接点「学习并验证」。
2. 训练行 A10 和 B20 用于确定操作。C30 验收单步，D40 留到部署后的完整任务。若出现歧义，在训练区增加能区分两种解释的示范。
3. 在「新的输入」框中试 `E50`。应返回 `deliveryZone`。下方可以看到学到的操作。再试 `J90`，应返回 `productModel`。
4. 关闭示范窗口。审核输出目录中的 `task.json` 后，可将其中的服务接入支持 stdio 的 MCP 客户端。窗口打开时使用原测试服务。关闭后该配置会在原端口临时启动相同的示例服务，端口占用则停止。一次启动一个示例客户端。

| 来源 | 用户确定的范围 | 学习结果 |
| --- | --- | --- |
| [CSV](../../examples/labels/stock.csv) | 只读快照 | 第 3 列查找，第 4 列作为 field 返回 |
| [可见表格](../web/table.md#按示范选列) | 本机页面的 URL | 第 2 列查找，第 1 列返回 |
| [OpenAPI](../api/spec-examples.md) | prior_list 和 current_list 两个 GET | 选择 current_list，用 code 查找，返回 tag |

三条路线都要成功，所有字段都须完全相等。如果一条路线缺行、调用失败或给出不同值，窗口清空结果。本例中的网页和接口共享同一份合成列表，文件也按这份数据准备。一致性检查能发现部分错误，共同错误仍会通过。

## 使用自己的来源

以非敏感文件为例。打开的表单为空，请填写真实存在、各不相同的键和期望返回值。这个例子可以填入 [lookup.json](../../examples/labels/lookup.json) 中的四对值。可自由设置合法的工具名和字段名。

```sh
node examples/labels/desk.mjs --file examples/labels/stock.csv --out .any2mcp/my-file
```

| 参数 | 作用 |
| --- | --- |
| `--file <path>` | [六种结构化文件](../files/dataset-examples.md)中的一份，启动时固定内容摘要，后续调用仍需该文件 |
| `--page <url>` | 已审阅的本机只读页面，使用可见表格和精确匹配，URL 不带查询或片段 |
| `--spec <file> --origin <origin> --candidate <id>` | 本地 OpenAPI JSON 文件，至多 2 MiB。每个候选 ID 单独批准。学习时对候选执行 GET，读取整份对象数组，查找键留在本机 |
| `--with-vim` 或 `--with-editor` | 在查找后，把中间值送到临时 Vim 或 [VS Code 测试窗口](../desktop/editor.md#两步编辑)，学习至多两步文本编辑。两者选一 |
| `--keep-examples` | 在输出目录另存原始示范 `lesson.json`，包含中间值和所用接口文档。仅在需要重学且允许本地保存时开启 |

文件、网页、接口能单独使用或组合核对。网页和 API 仅限 `http://127.0.0.1` 和 1024 以上端口。启动参数确定可用来源和编辑器，页面只提交示范、字段名和查询值。「学习并验证」会把样例交给这些程序，信任这些只读来源后再操作。离线窗口不加载第三方资源。不会更改用户的 MCP 配置。启动配置含本机绝对路径、参数和授权，应保存在本机。自选来源没有模拟服务器，需自行保持服务可用。

## 学会把文件里的字段交给桌面应用

```sh
node examples/labels/desk.mjs --with-editor --out .any2mcp/field-editor
```

这个预填示例只用文件和本机 VS Code。前几行提供查到的中间值，例如 `A10 → stockCount → STOCK_COUNT`。最后一行只给输入和最终答案。通过后尝试 `E50`，得到 `DELIVERY_ZONE`。编辑器在临时配置下运行，文字可能出现在屏幕上，学习和调用均会短暂打开窗口。另一个示例 `--with-vim` 将三条查询路线分别交给 Vim，E50 对应 `DELIVERYZONE`。两种合成示例使用不同的期望答案。

## 不打开窗口时

可以直接用[单步文件](../../examples/labels/lookup.json)或[文件到编辑器](../../examples/labels/editor.json)生成任务。以下命令只需文件和 CLI。

```sh
npm run build
node dist/cli.js preview-lesson examples/labels/lookup.json
node dist/cli.js learn examples/labels/lookup.json --allow-dataset examples/labels/stock.csv \
  --confirm-samples --out .any2mcp/one
```

`preview-lesson` 离线检查示范结构，展示名称、示范数量和路线，不输出行值。真实来源、授权、嵌入文档与动作能否执行，在 `learn` 中检查。单条路线使用 `mcp.json`，多条路线共用一个入口 `agreement.json`。若只希望客户端取得联合结果，只交付核对入口。核对入口只公开一个业务工具。示范窗口统一将所选入口写入 `task.json`。

```json
{
  "version": 1,
  "name": "print_label",
  "routes": [[{ "kind": "dataset" }, { "kind": "editor", "maxSteps": 2 }]],
  "examples": [
    { "input": { "sku": "A10" }, "via": ["stockCount"], "output": { "label": "STOCK_COUNT" } },
    { "input": { "sku": "B20" }, "via": ["boxWidthCm"], "output": { "label": "BOX_WIDTH_CM" } },
    { "input": { "sku": "C30" }, "via": ["parcelWeight"], "output": { "label": "PARCEL_WEIGHT" } },
    { "input": { "sku": "D40" }, "output": { "label": "BILLING_STATUS" } }
  ]
}
```

这份示例需要额外的 `--allow-editor`。`routes` 描述已知的软件先后关系。每条路线 1 到 4 步，最多 4 条等长路线，共用一组业务示范和同样的交接值。只接受一个字符串输入。查询的最后一步可返回 1 到 8 个字段，文本转换返回一个。每行按交接顺序写 `via`，单步与最后一行省略。纯查询可用 4 到 12 行，含文本转换或使用窗口时最多 9 行。各来源本身的长度、类型和唯一性限制仍然有效。

| 路线步骤 | 声明 | 启动时另外提供 |
| --- | --- | --- |
| 数据文件 | `dataset`，可指定 `snapshot` SHA-256 | `--allow-dataset`，有多个文件时用摘要消除歧义 |
| 可见网页表格 | `table` 和 `url` | `--allow-origin` 和 `--confirm-read` |
| OpenAPI | `spec`、`origin`、内嵌 `document` 对象和 `candidates` 数组 | `--allow-origin`、各项 `--allow-operation` 和 `--confirm-read` |
| 编辑器 | `editor` 或 `vim`，`maxSteps` 为 1 或 2 | `--allow-editor` 或 `--allow-vim` |
| 命令行过滤器 | `filter`，可指定 `profile` 摘要 | `--allow-filter` 指向审核过的配置 |

每条路线的 `report.json` 中，`observations` 展示训练和单步复验数量、选中列、操作或动作。报告保留结构，原始示范需独立管理。最后一行在选择和组合期间不可见。选定流程后启动新的 MCP 进程，重放全套示范并核对公开目录。

需要更多输入、未知的工具顺序、重复调用或现有能力目录时，使用[项目模式](generate.md)。要检查旧工具或更换文件，见[重新学习](../maintenance/refresh.md)。需要验证写操作时，使用原有带独立授权和读回的方式，本入口仅学习只读任务。
