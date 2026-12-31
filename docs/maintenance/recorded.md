# 录制任务的维护与回退

录制出的组合工具上线后，来源可能改版。`refresh --recorded` 读取经过审核的输入和正确答案，在原有授权范围内按步骤验证。即使同一操作在两个位置出现，也可以看到具体中断在哪一步。只有候选版本通过独立复验，才会把配置发布到新目录。

## 三个可复现实验

先安装依赖。演示仅使用合成数据。浏览器实验需要 Chrome 或 Chromium，插件实验需要受信任的本机 Node.js 安装，配送实验还需要 macOS 的 Darwin units。

```sh
npm ci --ignore-scripts
npm run upgrade
npm run peer-upgrade
npm run delivery -- --out .any2mcp/delivery
```

| 变化 | 实际执行与检查 |
| --- | --- |
| 网页输入框、按钮和结果区全部换位 | [库存页面](../../examples/upgrade/demo.mjs)先从三轮操作学习计算器，再在两轮跨工具教学中调用查表两次、计算一次。页面改变后，系统定位到 `step3`。只重新定位计算器，保留查表声明和原工作流。若减法也改成加法，复验拒绝。还原页面后，原客户端再次可用 |
| 配送服务从 1.0.0 变为 1.1.0 | [插件升级](../tools/peer-upgrade.md)核对两个方法在新旧服务中的接口、样例与留出结果。再对整条任务执行独立复验。测试包含方法示例没覆盖的东区费率变化，任务检查会阻止发布 |
| 配送 CSV 从 3 行扩到 15 行，三列全部换位 | [配送与长度换算](../../examples/upgrade/delivery.mjs)分别录制两个任务。更新后的运费任务按列名保留重量和仓区的含义，千克换克、配送区域与运费计算步骤继续使用原工具。独立的英寸换厘米任务保留原摘要。调用新网关核对 12 笔新增订单后，回退网关只接受原快照中的货单 |

打开 `.any2mcp/delivery/index.html`，在原版、候选版、恢复版之间切换。页面展示了实际 SDK 调用的记录。`BOX-104` 在原版和恢复版中均无法查询，在候选版中返回 120 分。该示例将非敏感合成数据写入本机网页，页面本身不执行工具。

- `candidate/gateway.json` 公开 `shipment(parcel)` 和 `to_cm(inch)`，不会直接公开查表与计费方法。
- `candidate/shipment/mcp.json` 只允许查询运费。示例输入 `{"parcel":"BOX-104"}`，预期 `{"fee":"120"}`。
- `candidate/report.json` 报告受影响的任务、步骤、结果字段与旧版摘要。
- `restored/gateway.json` 是从原版数据和流程重新验证得到的网关。`comparison.json` 可核对三份版本摘要。
- 这些配置引用绝对路径。保留数据和插件文件，移动位置后重新生成。

## 从现有教学任务采集复验材料

默认情况下，教学服务不会保存原始示范值。想日后重新核对任务，在创建教学配置或启动工作台时显式加 `--keep-examples`。该选项只在启动时指定，MCP 调用参数无法开启它。

```sh
npm run build
work=$(mktemp -d)
node dist/cli.js learn-dataset examples/dataset/halls.tsv --name lookup_hall \
  --column 馆名 --tools "$work/tools"
node dist/cli.js teacher-ui --tools "$work/tools" --workspace "$work/tasks" \
  --allow-dataset examples/dataset/halls.tsv --only lookup_hall \
  --confirm-samples --keep-examples
```

按[工作台的展馆示例](../workflows/teacher-ui.md)录制 `find_hall`。验证通过后，`$work/tasks/find_hall/` 是消费者目录。独立的 `$work/tasks/find_hall.examples.json` 是明文复验文件，权限为 `0600`，仅包含任务名、版本、来源模式、训练和留出行的外部输入与预期答案，无中间结果。它不能覆盖同名文件。请单独保管，不要随消费者目录分发。

v0.13 录制的流程也可手工准备相同格式。需 2 至 11 对训练样例和一对独立验收样例，字段名须与原任务一致。旧计算页如果没有控件标识，无法自动重定位。

```json
{
  "version": 1,
  "name": "find_hall",
  "sources": "granted",
  "examples": [
    {"input": {"code": "H-10"}, "output": {"hall": "东馆"}},
    {"input": {"code": "H-20"}, "output": {"hall": "西馆"}},
    {"input": {"code": "H-30"}, "output": {"hall": "北馆"}}
  ]
}
```

## 检查或发布一个版本

将审核过的 `a2m_publish` 响应中的 `pin` 或独立保存的消费者配置中 `--pin` 后面的摘要作为复验依据。不要把待检查包自己声明的摘要当作信任来源。退出教学窗口后，在刚才的终端运行。

```sh
printf 'PIN > '
read -r PIN
node dist/cli.js refresh "$work/tasks/find_hall.examples.json" --recorded \
  --bundle "$work/tasks/find_hall" --pin "$PIN" --confirm-samples \
  --allow-dataset examples/dataset/halls.tsv
```

系统重新核对原始工作流、调用范围、角色和来源，并按样例调用真实 MCP。它不执行待检查包内提供的客户端启动命令。输出为 `healthy` 或 `drift`。如需生成候选版本，追加 `--out 新目录` 并提供对应授权。健康且没有请求变更时，系统不重复发布。

| 操作 | 附加条件 |
| --- | --- |
| 网页控件换位 | 同一授权的 `--allow-origin`，提供 `--confirm-widget`。只对来自新式 `show-widget` 的已中断动作重新读取页面。对照输入约束、标签、按钮、结果区并重新绑定，之后用所有样例实际执行。见[重新定位规则](../web/relocate.md) |
| 数据快照替换 | 保留旧文件，使用两次 `--allow-dataset` 批准新旧文件。`--replace-dataset 旧摘要=新摘要` 指定两个文件内容的 SHA-256。若仅列顺序变化，可再加 `--allow-column-reorder`。仍要求格式、规范化列名集合、查询键和结果映射一致 |
| 本机 MCP 插件升级 | 保留两个版本的受信任单文件入口，逐个授权文件和本地方法名，传入 `--replace-peer 审核单.json`。新旧两个版本均要通过同一组方法级检查，见[审核单要求](../tools/peer-upgrade.md) |
| 回退 | 指向之前保留的健康包和旧来源，追加 `--restore --out 恢复目录`。原来使用的真实程序和数据必须仍可用，不能同时请求来源替换 |

多个任务可使用 `batch-pin 任务名=摘要 任务名=摘要` 组合独立审核过的版本。用所有复验文件调用 `refresh --recorded`，`--bundle` 指向任务的共同父目录。新目录中生成各项独立配置和一个网关。每份配置只包含该任务实际依赖的授权。任何任务未通过，整批候选都不会发布。

## 边界

- 仅支持已授权的只读图。录制版每个任务最多八步，允许同一工具重复使用。任务文件不得提供自定义来源或 `via`，无法新增操作或改动角色范围。已中断的任务不能同时作为数据或插件替换的健康基线。
- 一处输出不符时，会报告参与该字段计算的步骤，不会自动修改正确答案。即使所有样例都通过，也不能证明任意输入的业务语义相同。
- 发布产生新目录，不覆盖旧目录、不切换客户端、不恢复外部程序和数据库。旧版可用性依赖旧来源是否保留。请先检查报告，再决定是否使用新配置。
