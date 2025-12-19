# 5Amap（中国景区地图）

一个以 **MapLibre GL JS + 离线矢量瓦片** 为底图的中国景区地图应用：支持景区星级筛选、铁路叠加、移动端点位详情卡片，以及“一键定位到我的位置”。

> 前端是纯静态（`index.html` + `static/`），后端用 Flask 提供页面与 API；底图瓦片建议用 `tileserver-gl` 从本地 `MBTiles` 提供，适合自部署/内网/离线使用。

## 功能

- 离线矢量底图（MapLibre + tileserver-gl）
- 景区点位渲染与视口范围加载（避免一次性加载全量）
- 星级筛选（`≥ 3★ / ≥ 3.5★ / ... / 仅 5★`）
- 铁路图层开关（优先使用本地矢量铁路图层；否则回退到 OpenRailwayMap 栅格叠加）
- 移动端点位详情卡片；桌面端点击点位会在新窗口搜索“小红书”
- 左下角 `📍` 按钮：定位到我的当前位置（浏览器 Geolocation）
- 可选：接入 Umami 统计（模板按环境变量注入脚本）

## 架构概览

- `app.py`：Flask + Waitress
  - `GET /`：渲染 `index.html`（模板注入 tileserver/umami 配置）
  - `GET /api/景区数据`：按星级 + 视口边界返回景区点
  - `GET /api/统计信息`：简单统计
- `static/js/app.js`：地图交互、点位渲染、筛选/按钮等 UI 逻辑
- `static/js/map_style.js`：MapLibre Style（矢量瓦片 + glyphs 指向 tileserver）
- `docker-compose.yml`：`tileserver-gl`（底图）+ `app`（Web）+ `caddy`（HTTPS/反代）+ `umami`（可选）

## 快速开始（本地开发，不含 HTTPS）

### 依赖

- Python 3.10+
- （推荐）Docker：用于启动 `tileserver-gl`
- 本地底图：`basemaps/china.mbtiles`（体积较大，仓库不包含，见下文“离线底图（MBTiles）”）

### 1) 启动 tileserver-gl（提供矢量瓦片与字体）

在项目根目录执行：

```bash
docker run --rm -p 8080:8080 \
  -v "$PWD/basemaps/china.mbtiles:/data/china.mbtiles:ro" \
  maptiler/tileserver-gl:v4.13.0 \
  --mbtiles /data/china.mbtiles --port 8080
```

默认情况下，前端会自动使用 `http://<当前域名>:8080` 作为 tileserver 地址。

### 2) 启动 Web 应用

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python3 app.py
```

打开：

- `http://127.0.0.1:5000`

> 定位功能在 `localhost/127.0.0.1` 下通常可用；如果部署到非本地域名/IP，浏览器一般要求 HTTPS 才能定位。

## 大文件说明（为什么仓库里没有 `china.mbtiles`）

为了避免仓库体积过大，本项目默认不提交以下大文件（已在 `.gitignore` 中忽略）：

- `basemaps/china.mbtiles`（矢量瓦片 MBTiles，约数 GB）
- `data/china-latest.osm.pbf`（OSM 原始数据，约数 GB）

你可以按下文说明自行下载/构建，或在团队内部使用对象存储/网盘分发这些产物。

## 离线底图（MBTiles）

### 方案 A：直接准备一个 `MBTiles`

将你的矢量瓦片文件放到：

- `basemaps/china.mbtiles`

然后用 `tileserver-gl` 提供服务即可（见“快速开始”里的 `docker run ... tileserver-gl`）。

### 方案 B：从 OSM PBF 构建 `china.mbtiles`（tilemaker）

仓库里提供了 `tilemaker` 所需的 `config.json` 与 `process.lua`，你可以从 OSM PBF 构建 MBTiles。

1) 下载 OSM 数据（Geofabrik）

将文件保存到 `data/`：

```bash
mkdir -p data
curl -L -o data/china-latest.osm.pbf "https://download.geofabrik.de/asia/china-latest.osm.pbf"
```

（可选）想先跑通流程也可以下载更小的区域（例如 Monaco）替代 China。

2) 运行 tilemaker 生成 MBTiles

如果你本机已安装 `tilemaker`：

```bash
mkdir -p basemaps
tilemaker \
  --input data/china-latest.osm.pbf \
  --output basemaps/china.mbtiles \
  --config config.json \
  --process process.lua
```

说明：

- China 全量构建耗时/资源较大（取决于机器配置）。
- 如果构建时报错提示缺少 `coastline/...` 或 `landcover/...` 之类的 Shapefile：
  - 你可以按 `config.json` 里写的相对路径把对应数据放到项目目录；或
  - 直接在 `config.json` 中删除/注释掉引用这些 Shapefile 的 layer（例如 `ocean` / `urban_areas` / `ice_shelf` / `glacier` 等），先生成一个“基础可用”的 tileset。

## 部署（Docker Compose + Caddy + HTTPS）

该仓库提供了一个“全家桶”部署：App + tileserver + Caddy（反代/HTTPS）+ Umami（可选）。

### 1) 配置环境变量

复制并编辑 `.env`：

```bash
cp .env.example .env
```

如果你不需要 Umami，可保留默认或留空（页面仅在同时设置 `UMAMI_SCRIPT_URL` 和 `UMAMI_WEBSITE_ID` 时才注入统计脚本）。

### 2) 配置域名（Caddyfile）

编辑 `Caddyfile`，将示例域名替换为你自己的域名：

- `touristmap.cn`：主站（地图）
- `stats.touristmap.cn`：Umami（含 `/script.js`）

同时确保 DNS 已解析到服务器，并开放 80/443 端口。

### 3) 启动

```bash
docker compose up -d --build
```

部署完成后：

- 地图：`https://<你的主域名>/`
- tileserver：`https://<你的主域名>/tiles/*`（由 Caddy 反代）
- Umami：`https://<你的 stats 域名>/`

## 景区数据文件

后端默认从项目根目录读取 `scenic_data_tdt.txt`（UTF-8），每行用 `|` 分隔，共 11 列：

1. 景区名称
2. 省份
3. 城市
4. 星级（如 `★★★★★` / `★★★★☆` 等）
5. 经度（WGS84）
6. 纬度（WGS84）
7. 类型
8. 特色
9. 门票
10. 时长
11. 标签

> `app.py` 假设该文件中的经纬度已是 WGS84。若你的原始数据来自 BD-09/GCJ-02，请先自行转换后再写入该文件。

## 配置项（环境变量）

- `TILESERVER_ORIGIN`
  - 为空时：默认 `http(s)://<当前域名>:8080`
  - 若通过反代挂载为子路径：可设为 `/tiles`（配合 Caddy/Nginx）
- `TILESERVER_TILESET`：tileset id，默认 `v3`（用于拼接 `/data/<tileset>/{z}/{x}/{y}.pbf`）
- `UMAMI_SCRIPT_URL` / `UMAMI_WEBSITE_ID`：同时设置才会在页面注入统计脚本
- `STATIC_VERSION`：可选，覆盖静态资源版本号（用于缓存控制）

## API

### `GET /api/景区数据`

查询参数：

- `星级`：空或 `★★★★★ / ★★★★☆ / ★★★★ / ★★★☆ / ★★★` 等（后端按“≥”处理）
- `minLng` `minLat` `maxLng` `maxLat`：视口边界（经纬度）
- `limit`：最多返回数量（默认 10000）

响应：

```json
{ "total": 123, "data": [ { "name": "...", "lng": 0, "lat": 0, "rating": "..." } ] }
```

### `GET /api/统计信息`

返回总数与按星级统计。

## 开发调试

- 在 URL 上加 `?debug=1` 会启用部分调试输出（控制台日志/碰撞框等）。

## 归属与致谢（Attribution）

- `process.lua` 基于 OpenMapTiles schema 的数据处理逻辑，文件头注明 “Used under CC-BY 4.0”，请按其要求保留署名与归属信息。
- 底图数据通常来源于 OpenStreetMap 及其派生数据，使用/再分发时请遵守 OSM 的许可与署名要求。

## License

本仓库目前未包含 `LICENSE` 文件。若你计划将其作为开源项目发布，建议补充一个明确的开源许可证（例如 MIT / Apache-2.0），并在 README 中说明第三方数据与脚本的许可要求。

## Contributing

- 欢迎提交 Issue / PR（功能改进、Bug 修复、文档补充均可）
- 建议在 PR 中说明变更点，并附上本地验证方式（截图/录屏/复现步骤）
