# 地表形变专题

SAR 形变组维护 `surface_deformation`，每个点的指标为沿雷达视线的累计位移，单位 mm。正值表示靠近卫星，负值表示远离卫星。

[查看 2026 年南湖校区真实成果汇总及 28 期统计](RESULTS.md)。平台默认加载 4 个合成点，点号、位置与数值均为虚构，`demo=true`。真实统计与模拟快照分开保存。

## 离线联调

按根目录说明安装平台依赖，在项目根目录执行以下命令。专题无需新增运行依赖。

```powershell
python -m pytest backend/topics/surface_deformation -q
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8765
```

启动后选择“地表形变（视线向累计位移）”。查询“平均值”应得到 0.5 mm，查询 D2 应得到 −1.5 mm，D3 为缺测。D0 是合成样例的参考点。缺测不参与均值计算，样例没有逐点异常判定。可用平台的图文报告验证 PNG、PDF 和 Word 输出。

## 在授权环境加载已配准的真实点

本批次的 CGCS2000 平面成果使用 EPSG 4548，三度带中央经线 117°E，东坐标不带带号。经纬度版为 EPSG 4490。平台的 `mine_local_enh_m` 要求相对井口的东、北、高，向上为正，单位米。当前示意模型没有可核验的井口配准参数。正式观测需由测量组先完成坐标及高程配准，并记录原点、轴向、基准、转换参数和残差。

1. 从组内授权存储取得年度包的 `tables/campus_points.csv`，放在仓库外。该表的末期位移列为 `LOS_mm_20261218`，时间基准为 2026-01-09。
2. 测量组提供独立 UTF-8 CSV，表头严格使用 `point_id,east_m,north_m,height_m`。每行一个已配准的点。可仅提供部分点，编号必须唯一且与校园点表匹配。请勿将绝对投影坐标、经纬度或累计位移填入局部位置列。
3. 在仓库根目录运行以下命令。示例将解压后的私有目录放在项目同级，组内可自行替换路径。

```powershell
python -m backend.topics.surface_deformation.prepare_snapshot ../sar-private/tables/campus_points.csv ../sar-private/registered.csv ../sar-private/registered_snapshot.json
$env:MINE_TOPIC_SURFACE_DEFORMATION_FILE = (Resolve-Path ../sar-private/registered_snapshot.json).Path
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8765
```

工具只对已配准的编号做关联，不估算坐标转换，不推定高程。它检查字段、重复点、无效数值和未知编号，按点号排序后写入外部文件，`demo=false`。末期位移空值保留为 null。全区速率斑块筛选不能直接套用于单点累计位移，故 `abnormal` 保持未判定。

仅在可信环境使用真实点表，关闭外部问答并限制下载权限。移除 `MINE_TOPIC_SURFACE_DEFORMATION_FILE` 环境变量并重启即可恢复合成样例。撤回本专题 PR 后重启即可移除专题。

## 交接范围

公开仓库只保留汇总说明、接入工具、联调样例及测试。完整成果包含投影和经纬度两版的 GeoTIFF 与 GeoPackage、时序 CSV、离线查询页和报告，按组内权限单独交接。未经授权不再分发点位、配准参数、原始观测和导出物。
