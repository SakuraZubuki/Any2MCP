# 用单表 SQLite 离线快照生成查询工具

`learn-dataset` 可以从一份经过审阅的小型 SQLite 快照学习只读工具，输入为精确的 `key`，输出为预先选定的列。只使用已获授权、无敏感内容的独立导出文件。不要指向仍有程序在用的数据库、应用配置、浏览器或其他用户的数据。文件头和日志检查无法判断一份暂时空闲的数据库是否仍在使用。

## 运行真实的跨格式示例

在已安装项目依赖的仓库根目录运行 `npm run build && node examples/sqlite/demo.mjs`。[生成器](../../examples/sqlite/sample.mjs) 让 Python 的 sqlite3 在内存中创建三条虚构馆藏记录并导出快照。[演示程序](../../examples/sqlite/demo.mjs) 在临时目录里学习两个 SQLite 工具和一个 TSV 工具，启动 stdio MCP 并验证以下结果，最后删除目录。

| 步骤 | 输入 | 已验证的结果 |
| --- | --- | --- |
| `book_details` | 编号 `002` | 书名 `海风`、页数 `200`、价格 `18.75` |
| `book_hall` | 编号 `002` | 展厅代码 `H-20` |
| `hall_name` | 通过 `pipe` 接收上一步的代码 | [展馆表](../../examples/dataset/halls.tsv) 返回 `西馆` |

下面的命令可单独生成相同的合成快照、保留清单并查询。每次创建独立的临时目录。

```sh
npm run build
work=$(mktemp -d)
node --input-type=module -e '
  import { writeFile } from "node:fs/promises"
  import { libraryImage } from "./examples/sqlite/sample.mjs"
  await writeFile(process.argv[1], await libraryImage(), { flag: "wx" })
' "$work/library.sqlite"
node dist/cli.js learn-dataset "$work/library.sqlite" --name book_details \
  --key 编号 --column 书名 --column 页数 --column 价格 --tools "$work/tools"
node dist/cli.js call book_details '{"key":"002"}' --tools "$work/tools" \
  --allow-dataset "$work/library.sqlite" --only book_details
```

返回值为 `{"value_1":"海风","value_2":"200","value_3":"18.75"}`。单列时字段名为 `value`。和 [CSV、TSV 与 JSON](dataset.md) 相同，省略 `--key` 时会先检查 `id` 或 `编号` 等优先列的完整性和唯一性。其余列同样唯一时，仍优先采用合格的编号列。没有优先列且多个候选均合格时需显式指定。数据库的主键声明本身不会替代检查。

## 适用条件

- Python 3.11 以上版本，需要 sqlite3 提供 [Connection.deserialize](https://docs.python.org/3/library/sqlite3.html#sqlite3.Connection.deserialize) 和 [Connection.setlimit](https://docs.python.org/3/library/sqlite3.html#sqlite3.Connection.setlimit)。SQLite 需要 3.37 或更高版本，以便通过 [table_list](https://www.sqlite.org/pragma.html#pragma_table_list) 复核普通表类型、列数和行标识模式。演示和测试还使用同模块的 `serialize`。
- 在 macOS 或 Linux 上依次探测 `/opt/homebrew/bin/python3`、`/usr/local/bin/python3`、`/usr/bin/python3`、`/bin/python3`。需要信任本机这些位置的解释器。缺失所需能力时返回 `DATASET_SQLITE_UNAVAILABLE`。其他数据格式不需要 Python。
- 仅接受扩展名为 `.sqlite`、`.sqlite3` 或 `.db` 的普通文件，最多 512 KiB。必须有有效的 UTF-8 [SQLite 文件头](https://sqlite.org/fileformat2.html#the_database_header) 和匹配的页数。拒绝符号链接和 [WAL 格式](https://www.sqlite.org/c3ref/deserialize.html)。读取前后检查同名的 `-wal`、`-shm` 和 `-journal` 文件是否存在，不打开它们。如不符合要求，请从原程序另行导出独立快照，保留原文件和日志。
- 恰好一张普通行标识表。表名由字母、数字和下划线组成，不能以数字开头，最多 63 个字符。列名可用双引号包围，可含中文，双引号内还允许空格与连字符。支持 `TEXT`、`INTEGER`、`INT` 和有限的 `REAL`，可带列级 `NOT NULL`、单列 `PRIMARY KEY` 和表级 `STRICT`。允许主键的隐式索引。拒绝额外索引、视图、触发器、虚拟表、生成列、默认值、外键、其他复杂定义及 `NULL` 或二进制值。
- 数据为 2 至 2048 行、2 至 64 列。列名最多 120 个 UTF-16 代码单元，键最多 256 个，单元格最多 4096 个。一次至多返回 16 列。整数直接转换为十进制字符串，避免大整数在 JavaScript 中舍入。带前导零的编号应存为文本。实数按 Python 浮点数的字符串表示返回。
- 校验整张表，包括未选列。敏感表头检查依赖命名规则，无法识别所有私密数据。请审阅完整快照，包括可能残留在未使用页面中的内容。此功能仅用于可信文件，不能隔离恶意数据库。

## 授权和读取过程

学习不授予调用权限。清单保存格式、文件字节摘要、表格尺寸和列序号等信息，不保存源文件路径、表名、列名、查询语句或行值。`--allow-dataset` 必须提供同一格式、相同字节的文件。用 `--only` 指定允许的工具。每次调用重新检查文件、摘要、表结构和键。运行期间文件被替换或出现附属日志将返回 `DATASET_CHANGED`。

[读取器](../../src/dataset/sqlite.ts) 通过固定路径以 `-I -S -B -X utf8` 运行 Python，将快照字节通过标准输入传给独立进程，在 `:memory:` 中反序列化。Python 不接收用户路径、列名或查找键。它启用 [query_only](https://www.sqlite.org/pragma.html#pragma_query_only)，关闭 [trusted_schema](https://www.sqlite.org/pragma.html#pragma_trusted_schema)，限制附加数据库和触发器深度，并用 [授权回调](https://docs.python.org/3/library/sqlite3.html#sqlite3.Connection.set_authorizer) 只允许必要的元数据检查与读取。读取器只把从表结构中验证过的单个表名放入固定、有行数上限的整表读取语句。没有输入 SQL、选择表、启用扩展或指定连接的接口。用户查找键仅参与 JavaScript 内存中的精确匹配。

读取进程超时为 4 秒。SQLite [进度回调](https://docs.python.org/3/library/sqlite3.html#sqlite3.Connection.set_progress_handler) 每约 1000 条虚拟机指令检查一次，超过 500 次或 1.5 秒会停止读取。序列化结果最多 1 MiB。结构不支持、数据类型不符或超出读取预算时，进程统一返回 `DATASET_SQLITE_REJECTED`，不回传原始异常或数据。

运行 `npm run build && node --test test/dataset.test.mjs test/sqlite.test.mjs` 可复查普通数据集与 [SQLite 专项测试](../../test/sqlite.test.mjs)。缺少合适解释器时会跳过依赖它的用例，文件头和日志检查仍执行。
