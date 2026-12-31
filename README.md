# 矿井空间信息平台

平台维护三维展示、智能问答、制图、报告和公共接口。各协作组独立完成数据获取、预处理、算法和专题功能，通过 PR 接入。

**开发前先读 [专题接入准则](CONTRIBUTING.md)**。可直接复制[最小联调样例](docs/example_topic)。[PR 模板](.github/pull_request_template.md)列出了验收项。

## 井巷点云：三维展示与工程计量

进入平台默认打开「三维展示」：左侧首项、无右侧栏，**仅此页**有全景 / 地面 / 地下视角。导入 LAS 成功后程序自动重建、融合交叉口并修补孔洞，展示可完整连续观赏的表面；展示网格仅供浏览，不参与工程计量。表面加载中或失败只显示非阻塞提示，原始点云和工程功能不受影响；无点云时显示示意场景和导入提示。

「点云工程」仍在右侧「导入 LAS」上传，程序自动分巷、切断面并保留原有点云、工程模型、剖切、横纵剖面、形变和方量，页面直接以地下视角呈现且没有视角按钮。右侧「量测」切回原始点模式，在真实点云上拾取两点，显示局部坐标、空间距离、水平距离、有符号高差和坡度，可重测或结束；切换模式、离开页面会自动清理。详见[点云工程说明](docs/pointcloud.md)。

## 当前范围

- 「三维展示」支持全景、地面、地下、旋转缩放与复位视角，其他页面不显示视角切换。示意模型中的巷道控制点仅用于造型，不能用于测量或计算；点云展示表面仅供观赏，原始点与展示网格的区别见[点云工程说明](docs/pointcloud.md)。
- 默认没有业务专题，未加载专题时问答、制图和报告禁用。平台不再读取旧 SQLite、测温点、断面或原有导出目录中的历史文件。旧版二维、剖面和固定题库已移除。
- 接入后，三维视图叠加当前专题点。问答支持点号、概况、平均值、最大值、最小值、异常与缺测。可选 DeepSeek 负责识别问题类型，本地计算数值。
- 可单独生成专题图（PNG、PDF）、文字简报或图文报告（DOCX，可选 PDF）。文件存入 backend/output/topics/，每次生成新文件。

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

当前服务用于本地协作联调，无账号和文件权限隔离。请只在可信环境启动。接入生产资料前需完成授权、脱敏、访问控制与坐标配准。旧版界面截图仅作历史记录。
