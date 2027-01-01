# 看图教学 · 量一张 PNG

[图像实验室](../../examples/image-desk/window.mjs)用几组图片和数字示范生成一个只读 MCP 工具 `measure`。它只有一个输入 `image` 和一个输出 `amount`。给出不同的答案，系统会在宽度、高度、像素总数中找出唯一符合示范的量法。标签上印的数字只用于区分图片，窗口不做文字识别。

## 用合成图片试一次

在已安装依赖、Chrome 与本机读取工具的源码目录中运行下列命令。每次使用一个新目录。

```sh
npm run build
node examples/image-desk/window.mjs --out .any2mcp/image-lesson
```

默认生成八张灰度 PNG。窗口离线运行，点击缩略图可以查看原图的宽高与像素总数。默认由本机 `magick`、`exiftool`、`sips` 分别读取尺寸，每个结果都必须与 PNG 文件头一致。缺少其中一项时，请显式选择本机已有的工具，例如追加 `--reader magick --reader exiftool`。`sips` 仅适用于 macOS。

选择下表中的一列，按顺序把四个数填入窗口。无需输入列名。

| 图片编号 | 宽度 | 高度 | 像素总数 | 用途     |
| -------- | ---: | ---: | -------: | -------- |
| label1   |  284 |  116 |    32944 | 学习     |
| label2   |  300 |  128 |    38400 | 学习     |
| label3   |  268 |  134 |    35912 | 学习     |
| label4   |  292 |  114 |    33288 | 独立验收 |

1. 试着填入前三张的像素总数，第四张先填宽度 `292`。核对图片和允许的本机工具，勾选确认，再按“推断并生成工具”。验收会失败，窗口保留输入供修改。
2. 把第四行改成 `33288` 后重试。工具从前三行推断出要算像素总数，最后一行只用于检验该结论。
3. 选择没参与示范的 `label5`，点击“调用 measure”。该图为 320 × 146，MCP 返回 `{"amount":"46720"}`。换成 `label6` 时应得到 `34472`。
4. 关闭教学窗口后，将 `bundle/mcp.json` 内的 `mcpServers.any2mcp` 配置加入本机 MCP 客户端。调用 `measure` 时传入 `{"image":"label7"}`，应得到 `{"amount":"43056"}`。配置使用绝对路径，请保留原图、清单、`bundle/tools`、程序及依赖。

每次示范使用 3 至 12 张不同的图。训练行里至少有两个不同的答案。可以增删示范行，最后一行始终独立验收。如果训练样本都是正方形且答案等于边长，宽度与高度无法区分。请在训练行中加入一张宽高不同的图，再留另一张验收。

## 换成自己的图库

按[图集格式和 PNG 限制](raster.md#适用范围)准备 `images.json`，至少三张图，要试算未见图片则至少四张。审阅后用 `--collection` 允许窗口读取并预览该集合。

```sh
node examples/image-desk/window.mjs --out .any2mcp/artwork \
  --collection ./artwork/images.json --reader magick --reader exiftool
```

窗口离线预览通过校验的图片。提交后，CLI 核对预览时的集合摘要，用完即清除临时示范文件。试算会复查整个集合，任何图片变化都需在新目录重新教学。配置含本机路径，请勿公开。

## 无头验收

```sh
node examples/image-desk/window.mjs --out .any2mcp/image-check --check
```

直接运行 Node 脚本前先执行 `npm run build`。`--check` 只处理合成图片，不能与 `--collection` 同用。验收会检查图片预览、错误示范的拒绝、独立验收、两次窗口试算、关闭窗口后通过保存的配置重新启动并试算另外两张图，以及未知编号、多余路径参数和图像调换的拒绝。最后恢复合成图库并再次调用。

输出目录中有 `before.png`、`after.png`、`checks.json` 和 `bundle/mcp.json`。测试独立安装时，先构建源码仓库，然后在含可信 `node_modules/any2mcp/dist` 的目录运行下列命令。教学页面和合成素材来自源码仓库，清单校验、CLI、学习及服务使用当前目录安装的版本。

```sh
node /绝对路径/Any2MCP/examples/image-desk/window.mjs --out image-installed --installed --check
```
