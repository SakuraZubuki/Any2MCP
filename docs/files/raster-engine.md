# 本机 PNG 读取器

[读取器接口](../../src/raster/engine.ts)只接受已审核的本机程序和受限 PNG 快照。工作流的调用者提供集合中的图像 ID。文件名、命令行选项、识别语言和模型路径均不能由工具参数指定。

## 读取能力与本机验证

在 macOS 上用 [8 张合成数字标签](../../examples/raster/fixtures.mjs) 分别验证了以下程序。三个尺寸读取器逐张返回相同的宽、高，Tesseract 逐张返回预期的四位数字。不同机器上的程序和模型须重新验证。

| 读取器      | 实测版本 | 字符串结果        | 行为与一手资料                                                                                                                                                                                                                                |
| ----------- | -------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `magick`    | 7.1.2-24 | `width`、`height` | 从标准输入读取明确指定的 PNG。使用 [ImageMagick identify](https://imagemagick.org/identify/) 和[像素尺寸格式](https://imagemagick.org/escape/) `%w`、`%h`。                                                                                   |
| `exiftool`  | 13.55    | `width`、`height` | 仅读取 PNG 的 ImageWidth 和 ImageHeight。按 [ExifTool 官方命令说明](https://github.com/exiftool/exiftool/blob/master/exiftool) 将 `-config` 和空字符串放在首位以禁用默认用户配置，版本查询也如此。                                            |
| `sips`      | 316      | `width`、`height` | 仅限 macOS。[Apple TN2313](https://developer.apple.com/library/archive/technotes/tn2313/_index.html) 介绍了此系统工具。实机的 `man sips` 和 `/usr/bin/sips --helpProperties` 说明了查询标志 `-g` 与两个只读字段 `pixelWidth`、`pixelHeight`。 |
| `tesseract` | 5.5.3    | `text`            | 采用 [Tesseract 官方手册](https://github.com/tesseract-ocr/tesseract/blob/main/doc/tesseract.1.asc)中的标准输入、标准输出与单行模式 `--psm 7`，固定使用[英语模型](https://tesseract-ocr.github.io/tessdoc/Command-Line-Usage.html) `eng`。    |

返回的尺寸必须是无前导零的正十进制整数，并和 PNG 头一致。OCR 最多保留 256 个 UTF-16 码元，只移除一个末尾换行符。空白结果、多行、控制字符、格式控制符或无效 UTF-8 都会导致失败。

单行模式假设原图是单行印刷文本。即使输出只有一行，识别仍可能漏字、混淆相似字形或把多行合并。一次额外的点阵字母实验把 `TASTE` 识别成了 `THSTE`。请使用有预期结果的独立样例复验，与金额、编号等有关的结果应另行核对。

## 程序绑定和边界

1. `inspectReader(reader)` 只在固定安装目录查找工具，忽略调用者的 `PATH`，不接受其他程序名。支持 `/usr/bin`、`/opt/homebrew/bin`、`/usr/local/bin` 和 `/opt/local/bin` 下的常规安装，以及符合包名和版本目录结构的 Homebrew 链接。sips 固定为 `/usr/bin/sips`。Windows 暂未支持。
2. 每次探测都真实读取内置的[点阵 TEST 图](../../src/raster/engine-probe.ts)，尺寸为 240 × 108。返回的 `Engine` 仅含程序名、版本、程序入口文件的 SHA-256 摘要和探针结果摘要。Tesseract 的结果摘要还绑定 `eng.traineddata` 的文件摘要。
3. `readImage(engine, bytes)` 在首次异步操作前复制输入，调用[公共 PNG 验证器](../../src/raster/collection.ts)。图片至多 4 MiB，每边至多 4096 像素，面积至多 4,194,304 像素。仅接受无附加元数据、无交错、8 位单帧样本。通过版本和探针复核后才向所选程序传入快照。读取前后都会核对程序及英语模型，变更时不返回业务结果。
4. 子进程仅获得固定的最小环境和私有工作目录，通过参数数组启动，禁用 shell。除 sips 在私有目录使用独占创建、权限为 `0600` 的临时 PNG 外，其他程序通过标准输入接收图片。读取结束后删除临时目录。单次子进程上限 4 秒，单次检查或读取的进程启动与等待共用 12 秒预算，每个输出流上限 16 KiB。非零退出、标准错误输出、超时或无效结果均拒绝，错误不回显路径、图像或识别内容。

这些约束依赖可信的本机安装。程序摘要覆盖入口文件，未逐一绑定动态库、系统框架或 Perl 模块。进程仍以当前本机用户权限运行，没有专用操作系统沙箱。仅使用经过审核、非敏感的本地合成样本。

## 复现

已安装上述程序及英文模型时，在项目根目录运行以下命令。未设置测试开关时，仅执行纯本地格式检查和异常输入测试。

```sh
npm run build
ANY2MCP_RASTER_TEST=1 node --test test/raster-engine.test.mjs
```

[测试](../../test/raster-engine.test.mjs)覆盖每款程序的独立标签、读取中调用者修改原缓冲区、程序或探针证据不符、无效 PNG、非法工具名及 OCR 输出异常。测试不安装软件、下载模型或访问其他图片。
