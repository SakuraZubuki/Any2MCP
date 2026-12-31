# 从网页登记表到 LibreOffice 考务排班

[跨软件示例](../../examples/sheet/web.mjs)在本机启动一个只含静态 HTML 的合成登记页，从可见表格学习按考试号查询，再把查询结果送入两份独立生成的 XLSX 模板。MCP 客户端只调用 `exam_plan`，传入 `{"exam":"EX-35"}`，预期得到 `{"rooms":"8","spare":"17","proctors":"18"}`。

## 运行

需要已构建的项目、Chrome、可供项目使用的 LibreOffice Calc，以及已装有 openpyxl 和 XlsxWriter 的本机 Python 3。脚本不安装软件。可在仓库根目录检查模块，然后在新目录中运行实验。

```sh
python3 -c 'import openpyxl, xlsxwriter'
node examples/sheet/web.mjs --out .any2mcp/web-exams
```

验证独立安装包时，保留仓库依赖，在已经安装 `node_modules/any2mcp` 的测试目录中运行以下命令。

```sh
repo=/absolute/path/to/Any2MCP
node "$repo/examples/sheet/web.mjs" --installed --out ./web-exams
```

## 三步数据传递

| 步骤       | 资料来源                                     | 观察和复验                                                                                                                                                                     |
| ---------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `exams`    | [本机网页](../../examples/sheet/web-exams.html) | 用[三组查询](../../examples/sheet/web-table.json)学习可见登记表。前两组训练，第三组独立验收。查第三列考试号，取第四列已报名人数和第二列单室座位。校区、候补人数和楼栋表均不传出。 |
| `seating`  | openpyxl 写出 `rooms.xlsx`                   | A 列是人数，B 列是容量。C 列按人数除以容量向上取整，D 列计算空余座位。原文件没有缓存答案。                                                                                     |
| `staffing` | XlsxWriter 写出 `staff.xlsx`                 | 每间教室需要两名监考员。超过三间时另加两名巡视员，否则加一名。取 D 列的现行总人数。                                                                                            |

[生成程序](../../examples/sheet/web-office.py)只用于创建合成工作簿，写入器不参与生成后的 MCP 调用。两张表复用[考务示范](sheet-demo.md)的输入和预期值，模板列顺序发生变化，因此必须重新学习列映射。LibreOffice Calc 在隔离的临时表中复算。发布配置只授权登记页来源、两份指定工作簿和对应工具，未授予 Python 或 CSV 访问权限。

`generate` 使用 EX-31 和 EX-32 训练，EX-33 留出。它只允许登记表的两个返回值流入考场工具、考场工具的两个返回值流入监考工具。具体是哪个字段传给哪个参数，由示例确定。

## 验收和复用

脚本通过真实 stdio MCP 调用以下三场新考试。

| 考试号 | 已报名 | 每室座位 | 考场 | 空座 | 监考与巡视 |
| ------ | -----: | -------: | ---: | ---: | ---------: |
| EX-34  |     54 |       18 |    3 |    0 |          7 |
| EX-35  |    199 |       27 |    8 |   17 |         18 |
| EX-36  |    290 |       28 |   11 |   18 |         24 |

缺少网页授权时，工具不能读取页面。接着脚本先把报名人数的表头改成“待审核”，再单独将巡视阈值从三间改成两间。两次调用均应失败，不能返回排班结果。恢复原始内容后，新启动的 MCP 服务必须能计算 EX-36。验收结果保存在 `checks.json`，临时端口单独记录在 `launch.json`。

自动验收结束会关闭登记页服务。要复用发布配置，保留原目录和运行环境，先在仓库根目录用原端口启动页面。

```sh
port=$(node -p "require('./.any2mcp/web-exams/launch.json').port")
node examples/sheet/web-app.mjs "$port"
```

然后把 `.any2mcp/web-exams/bundle/mcp.json` 加载到本机 stdio 客户端，调用 `exam_plan`。结束后按 Ctrl+C 停止页面服务。
