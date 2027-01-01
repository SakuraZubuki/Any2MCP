# 从图片示范学习 MCP 工具

给出几张已审核的 PNG 和预期结果，Any2MCP 会判断每个输出字段对应宽度、高度、总像素数还是单行文字。测量与识别需分别批准。MCP 只接受清单中的图片编号，不能传入路径、网址、文件内容、命令或识别选项。

| 想完成的事 | 起点 | 输出 |
| --- | --- | --- |
| 从图片和预期数字教一次 | [图像实验室](image-desk.md) | 一个 `measure(image)` 工具 |
| 从纸面编号找到档案类别，同时测宽 | [档案查询](raster-demo.md) | 只对外暴露 `archive_scan(scan)` |
| 在现有工具库内检索和调用 | [工具库](../tools/library.md) 的 `--with-images` | 单独权限的测量、识别两个配置 |
| 评估增加新图后的误读风险 | [未筛选样本实验](#未筛选样本实验) | 已知答案、逐项核验和配置导出决定 |

## 先确认程序和数据

在仓库根目录执行 `npm ci --ignore-scripts` 和 `npm run build`。可准备自己的[图集清单](#适用范围)，或按下列步骤生成合成图片。

```sh
mkdir -p .any2mcp
mkdir -m 700 .any2mcp/pictures
node --input-type=module <<'JS'
import { fixtures } from './examples/raster/fixtures.mjs'
import { writeFile } from 'node:fs/promises'
const dir='.any2mcp/pictures'
const rows=await fixtures(dir)
const save=(name,value)=>writeFile(dir+'/'+name+'.json',JSON.stringify(value),{mode:0o600,flag:'wx'})
await save('initial',{version:1,items:rows.slice(0,5).map(({image:id,file})=>({id,file}))})
await save('answers',rows.slice(0,4).map(({image,width,height})=>({
  input:{image},output:{edge:width,total:String(Number(width)*Number(height))}
})))
JS
CLI="$PWD/dist/cli.js"
cd .any2mcp/pictures
node "$CLI" review-images initial.json
node "$CLI" discover-readers --reader magick --reader exiftool --confirm-images
```

`review-images` 校验格式，返回集合摘要、数量和总字节数。`discover-readers` 只向选定程序发送内置测试图，未通过时返回 `available: false`。两者都不授予调用权限。见[实测版本](#读取能力与本机验证)和[安装位置](#程序绑定和边界)。

## 学习与使用

以下各步沿用刚才的工作目录。学习使用 3 至 12 张不同图片，最后一张独立验收。不同示范必须具有相同的输出字段名，每个值都是字符串。要强制使用刚才审核的版本，可在学习命令中加 `--expect-images` 并给出看到的 `sourceDigest`。

```sh
node "$CLI" learn-image initial.json --reader magick --reader exiftool \
  --examples answers.json --name size --tools first --confirm-images
node "$CLI" catalog --tools first
node "$CLI" call size '{"image":"label5"}' --tools first --only size \
  --allow-images initial.json --allow-reader magick --allow-reader exiftool
node "$CLI" config --tools first --only size --allow-images initial.json \
  --allow-reader magick --allow-reader exiftool
```

前三张图让 `edge` 唯一对应宽度，`total` 唯一对应宽度乘高度。第四张验收。第五张应返回 `{"edge":"320","total":"46720"}`。若训练图全是正方形，边长无法区分宽高，学习会以 `RASTER_AMBIGUOUS` 停止。最后一张无法消除训练歧义。训练值不变、不同别名选择同一字段、验收值不符都会拒绝保存。

`config` 返回带版本摘要和绝对路径的客户端配置，仅供本机使用。识别文字时请另建工具，单独使用 `--reader tesseract` 并为每张图写一个期望的文字字段。

## 新增图片并重新确认

初始集合只有五张图。将范围扩大到八张，需要重新审阅集合和程序，回放原示范，确认原配置不变。将下面的 `PIN` 替换成初次学习报告里独立核对的 `fingerprint`。这个值标记单个工具，与 `config` 中的目录版本摘要不同。

```sh
node "$CLI" review-images images.json
PIN=原工具指纹
node "$CLI" learn-image images.json --reader magick --reader exiftool \
  --examples answers.json --name size --tools next --confirm-images \
  --previous first/size.json --pin "$PIN"
node "$CLI" diff next --tools first
node "$CLI" call size '{"image":"label8"}' --tools next --only size \
  --allow-images images.json --allow-reader magick --allow-reader exiftool
```

新报告应显示 `added: 3`，第八张图的宽度为 298。审阅差异时留意 `changedReaders`。程序升级后即使旧示范仍能通过，也需验证新的数据。此模式要求保留原有每个编号对应的字节、原工具名、同一批有序示范、同序读取器和字段含义。替换或删除旧图需作为新任务重新学习。旧工具不会自动获得新数据，旧目录不会被覆盖。仅在独立复验后为新目录生成使用配置。

## 未筛选样本实验

从仓库根目录运行 `node examples/raster/benchmark.mjs --out .any2mcp/quality`。需要本机 Tesseract 和英语模型。实验先用 3 张已知图生成识别工具，再将其扩充至 63 张图。新编号按 `(1049 + 2371 × i) mod 10000` 生成，`i` 从 0 到 59，保留前导零。数字均使用同一种自绘笔画、固定尺寸 300 × 128。所有图片在首次试读前确定，未按识别结果删换。

[实验脚本](../../examples/raster/benchmark.mjs)先通过真实 MCP 调用 60 张新图，再由独立进程使用 [verify](../maintenance/verification.md) 复核全部 63 张。`reference.json` 的答案直接来自制图前确定的字符串。`checks.json` 保存本次合成实验的预期值和识别值。`verification.json` 只含状态和差异字段。脚本运行成功表示两次测量一致，是否可交付请看 `configExported`。只有全部对照一致时脚本才写 `mcp.json`。

本机 Tesseract 5.5.3 对 60 张新图有 54 个完全一致、6 个错误、0 个拒绝。`5791` 读成 `9/791`，另 5 例把开头的 `5` 识别成 `9`，仍然符合四位数字格式。第二次复核同样发现这 6 个错误，没有导出新配置。这里的审核是该实验的发布条件，普通 `learn-image` 只检验提供的示范。真实应用中要对照独立的业务记录，不能凭一次识别决定写操作。

## 适用范围

把 `images.json` 与图片放在同一目录。前三张可用于学习和验收，第四张留给新调用。

```json
{
  "version": 1,
  "items": [
    { "id": "cover", "file": "cover.png" },
    { "id": "spine", "file": "spine.png" },
    { "id": "back", "file": "back.png" },
    { "id": "insert", "file": "insert.png" }
  ]
}
```

- 清单最多 32 KiB。编号以英文字母开头，后接英文字母、数字、下划线或短横线，共 1 至 63 个字符。文件名以英文字母或数字开头，还可含点、短横线和下划线，以小写 `.png` 结尾。编号、文件名分别忽略大小写去重，图像按字节去重。不跟随清单或文件末级的符号链接。
- 每个集合最多 64 张、合计 32 MiB。每次服务最多批准 8 个不同集合、共 64 MiB。单图最多 4 MiB，每边最多 4096 像素，总像素数最多 4194304。仅接受单帧、非交错、8 位灰度或 RGB 图，可带透明通道。[PNG 校验器](../../src/raster/collection.ts)只允许 `IHDR`、`IDAT`、`IEND`，带额外元数据的截图会被拒绝。
- 声明只存图集、编号、内容、示范与程序的摘要，短编号仍可能被猜出。配置、示范文件和逐项评估可能含路径或明文，请保存在受控目录。
- 调用前后重读整个集合。调整顺序或改名并更新清单不会改变身份。任一编号或图片字节变化都会阻止旧工具返回结果。

## 读取能力与本机验证

macOS 上的三个尺寸读取器对 [8 张合成标签](../../examples/raster/fixtures.mjs)逐张返回相同宽高，Tesseract 全部读对四位数字。换用[未筛选的新图](#未筛选样本实验)后出现 6 次误读，另一次点阵字母实验把 `TASTE` 读成了 `THSTE`。

| 读取器 | 实测版本 | 字符串结果 | 调用方式 |
| --- | --- | --- | --- |
| `magick` | 7.1.2-24 | `width`、`height` | 从标准输入读取 PNG，用 [ImageMagick identify](https://imagemagick.org/identify/) 的[格式符](https://imagemagick.org/escape/) `%w`、`%h` 取尺寸 |
| `exiftool` | 13.55 | `width`、`height` | 只读 PNG 的 ImageWidth 和 ImageHeight。按 [ExifTool 说明](https://github.com/exiftool/exiftool/blob/master/exiftool)在首位传 `-config` 和空字符串禁用用户配置，查询版本时同样处理 |
| `sips` | 316 | `width`、`height` | 仅限 macOS。用 `-g` 读 `pixelWidth`、`pixelHeight`，见 [Apple TN2313](https://developer.apple.com/library/archive/technotes/tn2313/_index.html)、`man sips` 和 `/usr/bin/sips --helpProperties` |
| `tesseract` | 5.5.3 | `text` | 用 [Tesseract 单行模式](https://github.com/tesseract-ocr/tesseract/blob/main/doc/tesseract.1.asc) `--psm 7` 和[英语模型](https://tesseract-ocr.github.io/tessdoc/Command-Line-Usage.html) `eng` 读单行印刷文字 |

尺寸必须是无前导零的正十进制整数，且和 PNG 头一致。OCR 只移除一个末尾换行符，最多保留 256 个 UTF-16 码元。拒绝空白、多行、控制字符、格式控制符或无效 UTF-8。识别器可能漏字或合并多行，请独立核对编号和金额。

## 程序绑定和边界

1. [读取器](../../src/raster/engine.ts)只检查 `/usr/bin`、`/opt/homebrew/bin`、`/usr/local/bin` 和 `/opt/local/bin` 的常规安装或符合包名和版本结构的 Homebrew 链接。忽略 `PATH`，固定使用 `/usr/bin/sips`，暂不支持 Windows。
2. `inspectReader(reader)` 读取内置的 [240 × 108 点阵 TEST 图](../../src/raster/engine-probe.ts)。返回的 `Engine` 包含程序名、版本、入口文件 SHA-256 和探针结果摘要，Tesseract 还绑定 `eng.traineddata` 的摘要。
3. `readImage(engine, bytes)` 在首次异步操作前复制并验证 PNG，复核版本和探针后才传入快照。读取前后核对程序及模型，变更时拒绝返回结果。
4. 子进程使用最小环境、私有临时目录和固定参数，禁用 shell。sips 独占创建权限为 `0600` 的临时 PNG，其他程序从标准输入读图，结束后清除临时目录。单个进程最多 4 秒，每次检查或读取共用 12 秒预算，每个输出流最多 16 KiB。非零退出、标准错误输出、超时或结果无效均拒绝，错误不回显路径、图片或文字。

程序以当前用户权限运行，没有专用系统沙箱。摘要未逐一绑定动态库、系统框架和 Perl 模块。仅使用可信本机安装和经过审核的非敏感样本。

## 读取器复验

安装上述程序和英文模型后在仓库根目录运行。省略环境变量只检查本地格式和异常输入。

```sh
npm run build
ANY2MCP_RASTER_TEST=1 node --test test/raster-engine.test.mjs
```

[测试](../../test/raster-engine.test.mjs)核对独立标签，覆盖读取中原缓冲区改变、程序或探针不符、无效 PNG、非法程序名与 OCR 输出异常。不会安装程序、下载模型或访问其他图片。
