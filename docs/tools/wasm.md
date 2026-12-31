# 从本机 WebAssembly 模块学习计算工具

`learn-wasm` 接收已审阅的小型 WebAssembly 核心模块和输入输出示范。它会找出唯一符合训练数据的导出函数及参数顺序，再用单独保留的示范复验。学习过程直接运行本机的 `.wasm`，无需为每个函数编写适配器。

## 计算可用库存

安装项目开发依赖后，在仓库根目录运行 `npm run wasm`。[演示](../../examples/wasm/demo.mjs)把[库存模块](../../examples/wasm/stock.wat)编译到临时目录，通过 CLI 学习并用独立的 MCP stdio 服务计算新输入，完成后清理。要保留工具，可以在新的示例目录依次运行以下命令。

```sh
npm run build
mkdir -p .any2mcp/wasm
./node_modules/.bin/wat2wasm examples/wasm/stock.wat -o .any2mcp/wasm/stock.wasm
node dist/cli.js learn-wasm .any2mcp/wasm/stock.wasm --name available_units --examples examples/wasm/examples.json --confirm-wasm --tools .any2mcp/wasm/tools
node dist/cli.js call available_units '{"inventory":"65","held":"12"}' --allow-wasm .any2mcp/wasm/stock.wasm --only available_units --tools .any2mcp/wasm/tools
```

[WABT](https://github.com/WebAssembly/wabt) 仅用于把演示和测试的 WAT 编译为二进制。已有符合下述条件的 `.wasm` 文件时，可直接学习。模块应来自可信来源，并经使用者审阅。`--confirm-wasm` 只允许学习时测试候选。调用或启动服务时要单独提供 `--allow-wasm`。该授权以整个模块的内容为单位，可用 `--only` 限定工具名。

[示范文件](../../examples/wasm/examples.json)使用以下格式。

```json
{
  "training": [
    { "input": { "inventory": "20", "held": "6" }, "expected": "14" },
    { "input": { "inventory": "127", "held": "83" }, "expected": "44" }
  ],
  "heldOut": [{ "input": { "inventory": "74", "held": "15" }, "expected": "59" }]
}
```

该模块包含三个二元函数和一个一元函数。两个字段各可排在第一位，因此有六个候选。训练数据选中 `available(inventory, held)`，留出的输入得到 `59`。调用时使用库存 65、已预留 12，MCP 返回 `{"result":"53"}`。

## 换用自己的模块

1. 将 3 至 8 组示范保存在不超过 16 KiB 的 JSON 文件中，其中至少两组训练、一组留出。每组使用相同的 1 至 3 个字段，输入组合不能重复。训练集里每个字段与期望结果都至少出现两种值。
2. 工具名、字段名和函数导出名使用 1 至 63 个 ASCII 字母、数字或下划线，首字符为字母，避开保留属性名。输入、期望值和返回的 `result` 都是十进制整数字符串，范围为 −2,147,483,648 至 2,147,483,647。拒绝前导零、`-0`、正号、小数、指数和空白。
3. 系统仅考虑参数数量相同的导出函数。每个输入恰好使用一次，不补常量。训练时试遍每种排列，最多 72 种、504 次执行。若两个导出都匹配，或加法一类可交换运算的两个参数顺序都匹配，学习会报告歧义。留出示范不会参与选择。
4. 用有区分度的示范覆盖业务边界。通过少量示范只能说明这些输入的结果相符。[WebAssembly 整数运算规则](https://webassembly.github.io/spec/core/exec/numerics.html)适用于中间值和结果。加减乘按 32 位回绕，有符号除法向零截断。除数为零或有符号除法溢出会使本次计算失败。涉及库存时应按自己的业务范围核对输入。

## 支持范围与执行边界

- 文件须为普通本地 `.wasm`，最大 16 KiB，文件本身不能是符号链接。授权解析只读取模块和校验结构。相同内容的重复授权会被拒绝。
- [结构检查器](../../src/wasm/format.ts)依据 [WebAssembly 模块编码](https://webassembly.github.io/spec/core/binary/modules.html)只接受依次出现的类型、函数、导出和代码段，每段最多 12 项。所有函数均接收 1 至 3 个 `i32`，仅返回一个 `i32`。导入、自定义段、全局变量、额外局部变量、内存、表、启动函数、数据段等均会被拒绝。带调试段或运行时依赖的常规编译产物可能无法使用。
- 每个函数体至多 128 条[指令](https://webassembly.github.io/spec/core/binary/instructions.html)，不计结束标志。允许读取参数、`i32.const`、`select`、整数判零及相等比较、有符号大小比较、加减乘、有符号除法及余数。拒绝循环、分支、函数调用和其他指令。
- 固定的[执行器](../../src/wasm/worker.ts)用 [WebAssembly JavaScript 接口](https://www.w3.org/TR/wasm-js-api-2/)编译已检查的字节，再核对导出和零导入。每次函数计算都创建新实例，不提供 WASI、系统接口或外部回调。每批使用单独的 [Node.js Worker](https://nodejs.org/api/worker_threads.html)，限时 2 秒，每进程最多 4 个并行 Worker。设置的老生代、新生代及栈限制分别为 24、4、2 MiB。这些是引擎限制，无法保证进程总内存上限或提供操作系统级隔离。
- 工具清单包含源文件 SHA-256 摘要、函数名、字段顺序、示范数量、候选数量和复验摘要。清单不保存模块路径、模块字节或示范值。两组固定合成输入用于复验，按字段名升序取 `[23, 7, 2]` 和 `[13, 41, 5]` 的前若干项。若合成输入会触发算术异常，该工具无法生成。
- 每次调用都重新读取授权文件，对照摘要，并使用同一份内存快照复验合成输入和执行本次计算。文件被替换、函数或参数顺序变化、复验结果不符都会中止当前调用。升级模块后应重新学习并[审阅变化](../maintenance/maintenance.md)。

## 常见失败

| 错误 | 处理方式 |
| --- | --- |
| `WASM_SOURCE`、`WASM_UNSUPPORTED` | 检查文件大小、类型、模块段和指令限制 |
| `WASM_EXAMPLES`、`WASM_INPUT` | 检查字段集合、字符串格式、数值范围与样例独立性 |
| `WASM_NO_MATCH`、`WASM_AMBIGUOUS` | 核对模块的导出和示范，确保训练集能够区分函数和参数顺序 |
| `WASM_HOLDOUT_FAILED`、`WASM_PROBE_FAILED` | 核对独立示范和合成输入是否符合函数定义域 |
| `WASM_CHANGED`、`WASM_WITNESS`、`WASM_CONTRACT` | 检查已授权文件及清单，必要时重新学习 |
| `WASM_TRAP` | 检查除数及数值范围 |
| `WASM_BUSY`、`WASM_TIMEOUT` | 减少并发，核对运行环境与模块复杂度 |

构建后运行 `node --test test/wasm.test.mjs`，可复验示例、三参数模块、授权、边界值、歧义和存量工具失效处理。
