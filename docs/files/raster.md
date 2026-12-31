# 从图片示范学习 MCP 工具

给出几张已经审核的 PNG 和你看到的结果。Any2MCP 可以从这些对应关系中确定一个输出字段指的是宽度、高度、总像素数还是单行文字。测量与识别需要分别批准。该能力适用于已经确认的本地图集，不能从 MCP 传入文件路径、网址、命令或任意文件内容。

| 想完成的事 | 起点 | 输出 |
| --- | --- | --- |
| 从图片和预期数字教一次 | [图像实验室](image-desk.md) | 一个 `measure(image)` 工具 |
| 从纸面编号找到档案类别，同时测宽 | [档案查询](raster-demo.md) | 只对外暴露 `archive_scan(scan)` |
| 在现有工具库内检索和调用 | [工具库](../tools/library.md) 的 `--with-images` | 单独权限的测量、识别两个配置 |
| 评估增加新图后的误读风险 | [未筛选样本实验](#未筛选样本实验) | 已知答案、逐项核验和配置导出决定 |

## 先确认程序和数据

以下命令从已执行 `npm ci --ignore-scripts` 和 `npm run build` 的仓库根目录运行。使用自己审核过的清单，也可用以下代码准备一个新的合成目录。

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

检查图集内容和程序版本。`review-images` 在本机校验格式，计算集合摘要，返回数量和总字节数。`discover-readers` 仅向选择的程序发送内置测试图。未通过的程序返回 `available: false`。两者都不会给服务授权。支持的安装位置与已测版本见[读取器说明](raster-engine.md)。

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

`config` 返回带版本摘要的客户端配置。它保留绝对路径，仅应在本机使用。MCP 输入仅允许清单中的 `image` 编号。需要文字时，另建一个工具，单独使用 `--reader tesseract` 并为每张图写一个期望的文字字段。单行英文模型可能把字形相近的字符混淆。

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

从仓库根目录运行 `npm run benchmark:raster -- --out .any2mcp/quality`。需要本机 Tesseract 和英语模型。实验先用 3 张已知图生成识别工具，再将其扩充至 63 张图。新编号按 `(1049 + 2371 × i) mod 10000` 生成，`i` 从 0 到 59，保留前导零。数字均使用同一种自绘笔画、固定尺寸 300 × 128。所有图片在首次试读前确定，未按识别结果删换。

[实验脚本](../../examples/raster/benchmark.mjs)先通过真实 MCP 调用 60 张新图，再由独立进程使用 [verify](../maintenance/verification.md) 复核全部 63 张。`reference.json` 的答案直接来自制图前确定的字符串。`checks.json` 保存本次合成实验的预期值和识别值。`verification.json` 只含状态和差异字段。脚本运行成功表示两次测量一致，是否可交付请看 `configExported`。只有全部对照一致时脚本才写 `mcp.json`。

本机 Tesseract 5.5.3 对 60 张新图有 54 个完全一致、6 个错误、0 个拒绝。`5791` 读成 `9/791`，另 5 例把开头的 `5` 识别成 `9`，仍然符合四位数字格式。第二次复核同样发现这 6 个错误，没有导出新配置。这里的审核是该实验的发布条件，普通 `learn-image` 只检验提供的示范。真实应用中要对照独立的业务记录，不能凭一次识别决定写操作。

## 适用范围

- 清单最多 32 KiB，采用[图集格式](image-desk.md#换成自己的图库)。编号、文件名分别忽略大小写去重，图像按字节去重。文件名仅允许同级英文或数字开头的 ASCII 名称，可含点、短横线和下划线，扩展名为小写 `.png`。不跟随清单或文件末级的符号链接。
- 每个集合最多 64 张、合计 32 MiB。每次服务最多批准 8 个不同集合、共 64 MiB。单图最多 4 MiB，任意边最多 4096 像素，面积不超过 4194304，仅限 8 位、非交错、无附加信息的灰度或 RGB 图，可以带透明通道。普通截图常附带色彩或分辨率信息，可能会被拒绝。
- 声明包含图集、编号、内容、示范与程序的摘要，不记录原始业务值和图像文件路径。可预测的短编号可能被猜出。配置、示范文件和逐项评估仍可能包含路径或明文，请保存在受控目录。
- 调用前后重读整个集合。文件调整顺序或改名且正确更新清单不会改变身份。编号或文件字节变化会阻止旧工具返回结果。审核与录制仅适用于可信本地系统，无法保证外部程序的所有间接依赖都未变化。
