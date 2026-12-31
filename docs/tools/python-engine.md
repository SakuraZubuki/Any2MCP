# 本机 Python 纯计算适配器

适合把自己维护、已经人工审阅的少量 Python 计算函数交给 Any2MCP 学习。例如可以让学习器从几个费率算法里选出与试算单一致的函数，再从返回字典里挑出金额和天数。参见[共享工位试算](python-demo.md)和[海报裁切示例](python-desk.md)。

## 预览和执行分开

在项目根目录执行以下命令，预览仓库中的合成示例和本机标准库。

```sh
npm run build
node dist/cli.js inspect-python examples/python/desk.py
node dist/cli.js inspect-python stdlib:calendar
```

对本地文件，预览只用 Python 官方的 [ast.parse](https://docs.python.org/3/library/ast.html#ast.parse) 读取语法树，不导入用户模块，也不执行函数、装饰器、参数默认值或返回注解。结果给出可用函数、源码行号、参数名与类型、运行时版本和摘要。预览不授予调用权限。实际学习和运行只可使用明确批准的来源与方法。

[运行器](../../src/python/engine.ts)为每次调用创建一个独立进程，复核来源和签名后，[固定的桥接程序](../../src/python/engine-worker.ts)才编译选中的函数体，并用 [types.FunctionType](https://docs.python.org/3/library/types.html#types.FunctionType) 和受限的内置名称创建函数。用户模块没有导入阶段。任务的参数通过标准输入以 JSON 数据传递，保持原有顺序，不插入 Python 源码、表达式或命令行。

## 可审阅的文件格式

```python
def portions(total: int, unit: int, /):
    if total < 1 or unit < 1:
        raise ValueError()
    return {"full": total // unit, "left": total % unit}
```

- 提供一个 UTF-8 的普通 `.py` 文件，上限 64 KiB。拒绝符号链接、可被所有人写入的文件、重复的顶层名称和无效编码。允许开头有模块文档字符串，随后只接受函数定义。最多 64 个定义，语法树最多 4096 个节点。
- 可用函数是公开、无装饰的同步顶层 `def`。支持 1 至 3 个必填位置参数，可带 `/`。每个参数都要直接标注 `str`、`int`、`float` 或 `bool`。不支持默认值、仅关键字参数、可变参数、泛型和字符串注解。返回注解不参与判断。函数名、参数名和字段名都使用以字母开头的 ASCII 标识符，上限 63 个字符，排除保留名。
- 支持普通局部变量赋值、算术、比较、布尔判断、`if`、切片、索引、有限的 f-string、`return` 和显式抛错。可用的计算内置函数有 `str`、`int`、`float`、`bool`、`len`、`abs`、`min`、`max` 和 `round`，以及少量固定方法，如 `strip`、`upper`、`split`、`replace`、`zfill` 和字典的 `get`。
- 文件内不支持导入、循环、推导式、类、跨函数调用或动态表达式执行。未通过语法和签名筛选的函数不会列为候选。即使函数出现在预览里，运行时仍会检查实参、计算边界和最终结果。

## 数据约定

每个字段都以非空字符串交接，最多 4096 个 UTF-16 码元。拒绝 NUL 和不完整的 Unicode 代理项。

| 类型    | 输入                                                                 | 返回                                               |
| ------- | -------------------------------------------------------------------- | -------------------------------------------------- |
| `str`   | 原样传递，包括看起来像算式的文本                                     | 原样返回                                           |
| `int`   | −999999 到 999999 的十进制整数，拒绝前导零、加号和负零               | 绝对值不超过 9007199254740991                      |
| `float` | 整数部分最多六位，可选一至六位小数，拒绝前导零、负零、加号和指数写法 | 有限值，按 Python `repr` 返回，保留 `3.0` 一类表示 |
| `bool`  | 仅 `true` 或 `false`                                                 | 同样使用小写                                       |

结果可为标量、1 至 8 项的平坦元组或 1 至 8 个字段的平坦字典。内部标量字段名为 `value`，元组按 `0`、`1` 等从零编号，字典保留公开键名。超过限制、嵌套结构、非有限浮点数和空结果都会失败。

参数超出声明的输入范围，或函数抛出 `ValueError`、`TypeError`、`IndexError`、`ArithmeticError` 及其子类时，此组配对返回 `null`。程序错误、摘要变化、结果不合规、超时或异常输出会终止计算，避免用一次运行故障排除竞争候选。

## 标准库范围

标准库来源独立于本地文件。桥接程序在固定名单中逐个使用 [inspect.signature](https://docs.python.org/3/library/inspect.html#inspect.signature) 检查实际签名。未提供可验证签名、带默认值或参数数目不固定的方法不会出现。例如本次没有开放 `math.hypot`。标准库方法行号记为 0。

| 来源                                                                     | 本机 CPython 3.15.2 已逐个调用的方法                                                                                 |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| [stdlib:calendar](https://docs.python.org/3/library/calendar.html)       | `isleap`、`weekday`、`monthrange`                                                                                    |
| [stdlib:math](https://docs.python.org/3/library/math.html)               | `ceil`、`floor`、`sqrt`、`fabs`、`degrees`、`radians`、`atan2`、`cos`、`sin`、`tan`、`acos`、`asin`、`atan`、`trunc` |
| [stdlib:unicodedata](https://docs.python.org/3/library/unicodedata.html) | `category`、`east_asian_width`、`combining`、`normalize`                                                             |
| [stdlib:colorsys](https://docs.python.org/3/library/colorsys.html)       | `rgb_to_hsv`、`hsv_to_rgb`、`rgb_to_hls`、`hls_to_rgb`、`rgb_to_yiq`、`yiq_to_rgb`                                   |

例如 `calendar.monthrange(2024, 2)` 在不同版本可能返回整数或星期枚举作为首项。桥接程序统一为整数，本机 CPython 3.9.6 和 3.15.2 都得到两个整数文本 `3`、`29`，分别表示星期四和二月天数。

## 本机边界和复现

- 仅搜索固定安装位置的 Python 3。使用 [Python 命令行选项](https://docs.python.org/3/using/cmdline.html) `-I -S -B -X utf8 -c`，禁用 shell，不继承用户设置的 Python 搜索路径或用户站点包。每次调用使用独立临时目录，结束后删除，工作目录不包含用户源码或参数文件。
- `sourceDigest` 绑定原始文件字节或被选标准库模块的文件字节，`programDigest` 绑定解释器入口文件，`bridgeDigest` 绑定固定桥接程序与隔离进程加载的运行时文件。执行前后复核。解释器、已加载的库文件或现有字节码缓存变更时可能需要重新审核。
- 每个进程的墙钟超时为 4 秒，输入最多 768 KiB，标准输出与错误流各限 256 KiB，错误不回显原文。使用 [resource.setrlimit](https://docs.python.org/3/library/resource.html#resource.setrlimit) 将 CPU 时间限制为 2 秒，并限制普通文件写入及核心转储。Linux 另设 256 MiB 地址空间限制，macOS 上没有等价的硬内存上限。
- 依赖可信的本机 Python 安装。语法限制和进程隔离不能替代操作系统沙箱，摘要也未穷尽所有动态库。仅处理已审核、非敏感的纯计算代码和样例。当前面向 macOS 与 Linux。

[运行器测试](../../test/python-engine.test.mjs)自动探测本机 Python。若要求缺失解释器也算失败，在项目根目录运行以下命令。

```sh
ANY2MCP_PYTHON_TEST=1 node --test --test-concurrency=1 test/python-engine.test.mjs test/python.test.mjs
```
