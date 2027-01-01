# 从八张数字标签学习档案查询

[档案示例](../../examples/raster/demo.mjs)生成八张印着四位编号的 PNG。MCP 客户端只提供一张已批准图片的 ID，例如 `{"scan":"label6"}`。发布的只读任务 `archive_scan` 返回 `{"series":"戏剧海报","width":"278"}`。编号、文件路径和柜位都不在返回结果中。实验只读取本机合成数据，不写入档案系统。

## 在 macOS 上复现

示例需要项目依赖、ImageMagick 7 的 `magick`、ExifTool、macOS 的 `sips` 和带英语模型的 Tesseract。四个阅读器都要通过本机探测。缺少任何一个都会停止，避免跳过共识检查。

在仓库根目录选择尚不存在的输出目录。

```sh
npm ci --ignore-scripts
npm run build
node examples/raster/demo.mjs --out .any2mcp/raster
```

再次运行时请更换输出目录，例如 `node examples/raster/demo.mjs --out .any2mcp/another-scan`。要验证离线安装包，请从已安装新版 `node_modules/any2mcp` 的独立测试目录执行以下命令，保留仓库依赖。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/raster/demo.mjs" --installed --out ./raster-installed
```

[生成器](../../examples/raster/fixtures.mjs)用 Node 自绘数字笔画，以 zlib 压缩扫描行并计算 CRC。无需外部图片或字体。每张标签均为 8 位灰度、非交错 PNG，只含 `IHDR`、`IDAT` 和 `IEND`。八个宽度和八个高度各不重复。图片文件名与 `images.json` 均不含纸面编号。

## 从示范到任务

1. `discover-readers` 用内置图片实测四个阅读器并记录版本。随后分别运行两次 `learn-image`。每次用前两张标签找字段匹配，用第三张独立核对。三种测量程序都必须与 PNG 头的宽高一致，再计算总像素数。OCR 单独使用 Tesseract 英语单行模式。脚本还用第四张图直接调用两个已学习工具。
2. [任务示范](../../examples/raster/task.mjs)只包含图片 ID、档案类别和最终宽度。独立策略由 `preview-discovery` 的范围和六条授权规则组成。两种图片工具都只接收 `input.scan`。本机 CSV 可尝试纸面编号或测量值作为查询键。允许的输出也有多个候选字段，学习器需要从示范中确定实际的键和输出列。
3. `discover` 使用前三组业务答案搜索，第四组核对来源，第五组检查完整任务。最初清单的顺序是 CSV、测量、OCR。系统学会用 OCR 读出的编号查询[对照表](../../examples/raster/archive.csv)第一列，返回第二列的类别。另一路从测量结果的三个字段中选出宽度。
4. 通过官方 MCP SDK 启动 `bundle/mcp.json` 中的服务，检查只暴露 `archive_scan` 并运行未参加两轮学习的标签。关闭连接后，脚本从同一配置启动独立进程，确认恢复后的标签仍可读取，再用原发布摘要和授权执行 `refresh`。

```mermaid
flowchart LR
  S["scan · 已批准图片 ID"] --> T["read_mark · Tesseract"]
  T -->|纸面编号| C["CSV 查档"]
  C --> A["series · 档案类别"]
  S --> G["measure · 三个阅读器核对尺寸"]
  G --> W["width · 像素宽度"]
```

| 工具 | 学到的输出别名 | 检查内容 |
| --- | --- | --- |
| `measure` | `wide`、`tall`、`area` | 宽、高、宽乘高 |
| `read_mark` | `serial` | 单行印刷数字 |
| `archive_scan` | `series`、`width` | 只返回档案类别和像素宽度 |

## 验收和重新调用

在 `checks.json` 中核对 `verification.passed` 为 5、`restarted` 为 `true`、`refresh` 为 `healthy`，并检查三组新输入的结果。

| 图片 ID | 档案类别 | 宽度 |
| --- | --- | ---: |
| `label6` | 戏剧海报 | 278 |
| `label7` | 展览图录 | 312 |
| `label8` | 电影剧照 | 298 |

`rejected` 记录 11 个拒绝场景。故意写错第三张图的 OCR 答案，学习必须失败。分别缺少四种阅读器之一或缺少图片集授权，任务都不能发布。服务拒绝未知 ID、文件名、多余参数和对内部工具的直接调用。最后，在同一 MCP 会话中交换 `label6.png` 与 `label7.png` 的内容，文件名和 ID 不变，两张图仍是有效且不同的 PNG。服务必须拒绝原 ID 的调用。脚本在 `finally` 中还原自己生成的两张图片，并逐字节核对。

可将输出目录下的 `bundle/mcp.json` 导入支持 stdio 的本机客户端。保留运行时、图片和对照表的原位置，配置使用绝对路径。请先核对授权清单和 `pin`。如要查看实际推断结果，可对照 `request.json`、`policy.json`、`bundle/report.json` 的 `discovery.graph` 和 `bundle/evidence/project.json` 的 `bindings`。本示例启用了 `--keep-examples`，维护证据包含示范与中间值。

本机实测版本为 ImageMagick 7.1.2-24、ExifTool 13.55、sips 316 和 Tesseract 5.5.3。最终八张合成标签在该环境下均识别正确。制作样例时有两组原始数字被误读，已更换数字组合。这个实验用于验证数据流、重启和拒绝行为，不能据此估计真实扫描件的 OCR 准确率。三阅读器共识仅覆盖尺寸，文字仍由单个模型识别。
