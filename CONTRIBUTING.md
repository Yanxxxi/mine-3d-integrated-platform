# 专题接入准则 v1

温度、地表形变和其他组各自维护一个稳定的专题 ID。每个 PR 只提交一个可独立验证的专题或一次公共接口调整。先在团队中确认 ID、负责人、单位和坐标基准，分支可命名为 feat/temperature。相同目录请由原维护组协调改动。

## 1. 最小接入

在仓库根目录执行以下命令，随后按 README 启动或重启后端。该样例只用于联调，默认不会注册。

~~~powershell
Copy-Item -Recurse docs/example_topic backend/topics/example_topic
.\.venv\Scripts\python.exe -m pytest backend -q
~~~

在工作台选择“接入验证”，应看到 3 个点。查询“平均值”返回 2 m，查询 C 返回缺测。生成图文报告应能下载 PNG、地图 PDF 和 Word。请在提交前将 example_topic 目录重命名为本组 ID，同步修改清单 id 与成果 topic_id，换成本组样例和说明。

~~~text
backend/topics/<id>/
  manifest.json       必需，平台启动时自动发现
  snapshot.json       文件模式，提交小型脱敏模拟成果
  provider.py         可选，程序模式的成果读取入口
  api.py              可选，组内独立 API
  test_<id>.py        组内算法和接口测试
  README.md           数据说明、复现命令和负责人
web/src/modules/<id>/
  Panel.vue           可选，当前专题的扩展面板
web/tests/<id>.test.ts 可选，前端逻辑测试
~~~

数据采集、预处理、推理和异常判断由各组完成。耗时算法离线运行，服务只读取已生成的成果。各组可自行组织目录内的脚本和算法环境。普通接入无需修改 main.py、App.vue、MineScene.vue 或共享依赖。公共改动请单独说明兼容性和回退方式。

### 导航入口

后端发现有效清单后，前端从 GET /api/topics 读取列表，在左侧「工程分析」自动生成入口。请用简短、可区分的 name，收起导航时会显示前两个字符。点击专题会在三维视图叠加点位，右侧显示数据和可选的 Panel.vue。智能问答、制图与报告沿用当前专题。新增专题无需修改 ModuleNav.vue，也无需在顶部或右侧添加入口。

## 2. 清单与成果

参照 [manifest.json](docs/example_topic/manifest.json) 和 [snapshot.json](docs/example_topic/snapshot.json)。以 [Pydantic 模型](backend/topics/__init__.py) 为准，未知字段会被拒绝。

| 字段 | 约定 |
| --- | --- |
| id | 与目录名相同，首字符小写字母，其后小写字母、数字或下划线，总长最多 48。推荐 temperature、surface_deformation。 |
| name、owner、unit | 中文展示名、维护组和单位。一个专题一个指标、一种单位。 |
| mode | file 读取 JSON，provider 调用本组 provider.py 中无参数的同步 load()，返回同结构 dict。 |
| schema_version、topic_id、unit | 版本固定为字符串 "1"，专题 ID 和单位须与清单一致。 |
| coordinates | 固定 mine_local_enh_m。pos 为 [东, 北, 高]，单位米，井口为原点，向上为正。前端统一转换为 [东, 高, -北]。 |
| epoch、demo | 有效日期 YYYY-MM-DD，布尔值标明是否模拟。仓库样例必须为 true。 |
| source、algorithm | 数据来源及批次、算法及版本。另在组内说明授权范围、采集时间、时区、原始坐标系、配准参数、基准期、精度与适用边界。 |
| points | 单期点数组，最多 5000 个。空数组表示暂无观测。 |
| id、pos、value、abnormal | 点号为非空且期内唯一的字符串。坐标必须是三个有限数。value 为有限数或 null，缺测不参与统计。abnormal 为 true、false 或 null，省略即未判定，缺测时只能省略或为 null。 |

温度组需约定测量对象、温标和异常判据。形变组需说明位移方向、参考点、基准期和正负号。坐标中的高程和形变指标分别放入 pos[2] 与 value。禁止直接把经纬度、投影绝对坐标或像素坐标当作局部米坐标。示意模型尚无真实矿区配准参数。

运行时可设置环境变量，例如 $env:MINE_TOPIC_TEMPERATURE_FILE = 'D:\results\temperature.json'。外部文件需与样例同结构，建议写完临时文件后原子替换。程序模式的 load() 应确定且可离线运行，返回稳定排序，不在每次请求时填充当前时间。提供默认模拟输入和真实数据切换说明。

## 3. 公共接口

| 方法和路径 | 输入与行为 |
| --- | --- |
| GET /api/topics | 返回有效清单数组。新增或修改清单后重启服务。 |
| GET /api/topics/{id} | 返回 data 和 revision。data 为该专题当前快照。 |
| POST /api/query | 传 topic_id、revision、text 和可选 use_ai。返回 answer、mode。默认不联网，不生成文件。 |
| POST /api/exports | 传 topic_id、revision、kind。map 为专题图，report 为文字简报，report_map 为图文报告。返回 files 数组，每项含 name、url。 |
| GET /api/files/{name} | 通过返回的 url 下载文件。 |

~~~powershell
$api = 'http://127.0.0.1:8765/api'
$r = Invoke-RestMethod "$api/topics/example_topic"
$selection = @{topic_id='example_topic'; revision=$r.revision}
$body = ($selection + @{text='A'}) | ConvertTo-Json
Invoke-RestMethod "$api/query" -Method Post -ContentType 'application/json' -Body $body
$body = ($selection + @{kind='report_map'}) | ConvertTo-Json
Invoke-RestMethod "$api/exports" -Method Post -ContentType 'application/json' -Body $body
~~~

404 表示未接入，422 表示请求格式错误，503 表示成果加载或校验失败。409 表示成果已变化或当前无点可导出，先刷新并确认期次。revision 用于校验快照一致性，不提供历史版本检索。

## 4. 扩展功能

对时间序列、栅格、矢量面或专用算法，组内可通过 api.py 导出 FastAPI APIRouter 实例 router。平台自动加前缀 /api/modules/{id}。不要重复声明前缀。示例代码如下。

~~~python
from fastapi import APIRouter

router = APIRouter()

@router.get("/status")
def status():
    return {"ready": True}
~~~

同名目录下的 Panel.vue 由 Vite 自动发现并按需加载。使用 scoped 样式，读取只读快照，切换专题时清理订阅、计时器与请求。示例代码如下。

~~~vue
<script setup lang="ts">
import type { Snapshot } from '../../topics'
defineProps<{ snapshot: Snapshot }>()
</script>

<template>
  <p>本期共 {{ snapshot.points.length }} 个点</p>
</template>
~~~

扩展面板和接口需有有效清单和快照。没有点成果时可传空数组。通用三维叠加、统计问答和制图报告仅消费 v1 标量点。原生栅格、时序、多期比较或新问答意图若需进入公共能力，请先用接口 PR 约定新版本、样例、测试和旧版兼容方案。组内 Python 与平台同进程运行，合并前必须审查代码和依赖。

## 5. 提交前验收

~~~powershell
.\.venv\Scripts\python.exe -m pytest backend -q
npm --prefix web test
npm --prefix web run build
# 涉及界面时另开终端启动 npm --prefix web run dev
npm --prefix web run test:smoke
~~~

- 组内测试覆盖已知答案、缺测、异常边界、单位与坐标转换。文件样例可在无密钥、无业务网络环境下复现。检查失败是否影响其他专题。
- PR 附负责人、数据出处与许可、算法依赖及版本、复现命令、预期结果、验证日志和回退方式。界面变化附桌面截图。
- 不提交真实原始观测、敏感位置、令牌、数据库、模型权重、导出物或机器路径配置。大文件放在组内授权存储，提交说明与小型模拟数据。
- 提交前检查 git diff 和 git status。回退单个专题可撤回对应 PR 后重启服务，涉及前端时重新构建。平台维护者负责公共接口和集成回归，组内负责人确认数据与算法正确性。
