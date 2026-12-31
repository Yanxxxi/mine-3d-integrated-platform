# 矿井空间信息平台

平台维护三维展示、智能问答、制图、报告和公共接口。各协作组独立完成数据获取、预处理、算法和专题功能。

**开发前先读 [专题接入准则](CONTRIBUTING.md)**。可直接复制[最小联调样例](docs/example_topic)。[PR 模板](.github/pull_request_template.md)列出了验收项。

## 井巷点云：三维展示与工程计量

进入平台默认打开「三维展示」：一体三维展示地上地下模型，导入 LAS 成功后程序自动重建、融合交叉口并修补孔洞，展示可完整连续观赏的表面模型。

「点云工程」通过「导入 LAS」上传点云，程序自动分巷、切断面并保留原有点云、工程模型、剖切、横纵剖面、形变和方量[点云工程说明](docs/pointcloud.md)。

## 本地启动

推荐 Python 3.12、Node.js 24 和 npm。在项目根目录执行以下 PowerShell 命令。

~~~powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
npm --prefix web ci
npm --prefix web run build
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8765
~~~

打开 [工作台](http://127.0.0.1:8765/) 和 [接口文档](http://127.0.0.1:8765/docs)。macOS、Linux 使用 .venv/bin/python，制图时需安装中文字体。开发时可另开终端运行 npm --prefix web run dev，访问 http://127.0.0.1:5173/ 。Vite 代理 /api 至 8765。更新前端后需重新构建供后端托管的页面。

## 可选环境变量

| 变量 | 作用 |
| --- | --- |
| DEEPSEEK_API_KEY、DEEPSEEK_MODEL、DEEPSEEK_TIMEOUT | 用户勾选后才可将问题文本送至 DeepSeek。缺少密钥或服务失败时使用本地规则。 |
| MINE_QGIS_PYTHON | QGIS 的 Python 启动程序。未设置或调用失败时以 Matplotlib 制图。 |
| MINE_SOFFICE | LibreOffice 可执行文件。自动检测失败时只提供 Word。 |
| MINE_OUTPUT_DIR | 导出根目录，下载服务只挂载其 topics 子目录。 |
| MINE_TOPIC_组名大写_FILE | 文件模式的外部成果文件路径，具体示例见接入准则。 |

