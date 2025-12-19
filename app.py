from flask import Flask, render_template, jsonify, request
import sys
import os
import time

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
app = Flask(
    __name__,
    template_folder=BASE_DIR,
    static_folder=os.path.join(BASE_DIR, "static"),
)
def _get_static_version() -> str:
    env = os.environ.get("STATIC_VERSION", "").strip()
    if env:
        return env
    try:
        candidates = [
            os.path.join(BASE_DIR, "static", "js", "app_util.js"),
            os.path.join(BASE_DIR, "static", "js", "map_style.js"),
            os.path.join(BASE_DIR, "static", "js", "app.js"),
        ]
        return str(int(max(os.path.getmtime(p) for p in candidates if os.path.exists(p))))
    except Exception:
        return str(int(time.time()))

# 全局变量存储景区数据
景区数据 = []

def 加载景区数据():
    """加载txt中的景区数据"""
    global 景区数据
    try:
        景区数据 = []

        # scenic_data_tdt.txt 中的经纬度已经是 WGS84 坐标：
        # 由 convert_coords.py 从百度 BD-09 -> GCJ-02 -> WGS84 转换而来，
        # 这里直接作为天地图底图的坐标使用。
        data_file = 'scenic_data_tdt.txt'
        print(f"正在从以下路径加载景区数据: {data_file}")
        with open(data_file, 'r', encoding='utf-8') as f:
            for line in f:
                parts = line.strip().split('|')
                if len(parts) >= 11:
                    景区数据.append({
                        '景区名称': parts[0],
                        '省份': parts[1],
                        '城市': parts[2],
                        '星级': parts[3],
                        '经度': parts[4],
                        '纬度': parts[5],
                        '类型': parts[6],
                        '特色': parts[7],
                        '门票': parts[8],
                        '时长': parts[9],
                        '标签': parts[10]
                    })
        print(f"成功加载 {len(景区数据)} 个景区数据")

    except Exception as e:
        print(f"加载数据失败: {e}")
        import traceback
        traceback.print_exc()
        景区数据 = []

@app.route('/')
def 主页():
    """主页面"""
    user_agent = request.headers.get('User-Agent', '').lower()
    is_mobile = any(keyword in user_agent for keyword in ['mobile', 'android', 'iphone', 'ipad', 'ipod', 'windows phone'])
    tileserver_origin = os.environ.get("TILESERVER_ORIGIN", "").strip()
    tileset_id = os.environ.get("TILESERVER_TILESET", "v3").strip() or "v3"
    umami_script_url = os.environ.get("UMAMI_SCRIPT_URL", "").strip()
    umami_website_id = os.environ.get("UMAMI_WEBSITE_ID", "").strip()
    return render_template(
        'index.html',
        is_mobile=is_mobile,
        tileserver_origin=tileserver_origin,
        tileset_id=tileset_id,
        static_version=_get_static_version(),
        umami_script_url=umami_script_url,
        umami_website_id=umami_website_id,
    )

def 星级匹配(item_rating, filter_rating):
    """判断星级是否匹配筛选条件"""
    if not filter_rating:
        return True

    # 将星级转换为数字进行比较
    def 星级转数字(rating_str):
        if not rating_str:
            return 0
        rating_str = str(rating_str).strip()

        # 完整星级映射
        full_map = {
            '★': 1, '★★': 2, '★★★': 3, '★★★★': 4, '★★★★★': 5,
            '★☆': 1.5, '★★☆': 2.5, '★★★☆': 3.5, '★★★★☆': 4.5
        }

        if rating_str in full_map:
            return full_map[rating_str]

        # 如果不在映射表中，尝试计数星号
        star_count = rating_str.count('★')
        half_count = rating_str.count('☆')
        return star_count + half_count * 0.5

    item_val = 星级转数字(item_rating)
    filter_val = 星级转数字(filter_rating)

    return item_val >= filter_val

@app.route('/api/景区数据')
def 获取景区数据():
    """获取所有景区数据的API接口"""
    if not 景区数据:
        return jsonify({"error": "数据未加载"})

    # 获取查询参数
    星级筛选 = request.args.get('星级', '')
    限制数量 = request.args.get('limit', 10000, type=int)

    # 视口边界过滤参数（经纬度边界）
    def _get_float(name):
        v = request.args.get(name)
        try:
            return float(v) if v is not None else None
        except Exception:
            return None

    min_lng = _get_float('minLng')
    max_lng = _get_float('maxLng')
    min_lat = _get_float('minLat')
    max_lat = _get_float('maxLat')

    # 过滤数据
    数据 = 景区数据[:]

    # 按星级筛选
    if 星级筛选:
        数据 = [item for item in 数据 if 星级匹配(item['星级'], 星级筛选)]

    # 视口边界过滤
    if None not in (min_lng, max_lng, min_lat, max_lat):
        filtered = []
        for item in 数据:
            try:
                经度 = float(item['经度'])
                纬度 = float(item['纬度'])
                if (min_lng <= 经度 <= max_lng) and (min_lat <= 纬度 <= max_lat):
                    filtered.append(item)
            except (ValueError, TypeError):
                continue
        数据 = filtered

    # 限制返回数量
    数据 = 数据[:限制数量]

    # 转换为JSON格式
    结果 = []
    for item in 数据:
        try:
            经度 = float(item['经度'])
            纬度 = float(item['纬度'])

            # 检查经纬度范围是否合理
            if not (-180 <= 经度 <= 180) or not (-90 <= 纬度 <= 90):
                continue

            结果.append({
                'name': item['景区名称'],
                'province': item['省份'],
                'city': item['城市'],
                'rating': item['星级'],
                'lng': 经度,
                'lat': 纬度,
                'type': item['类型'],
                'feature': item['特色'],
                'price': item['门票'],
                'duration': item['时长'],
                'tags': item['标签']
            })
        except (ValueError, TypeError, OverflowError):
            continue

    return jsonify({
        "total": len(结果),
        "data": 结果
    })

@app.route('/api/统计信息')
def 获取统计信息():
    """获取数据统计信息"""
    if not 景区数据:
        return jsonify({"error": "数据未加载"})

    # 统计星级
    星级统计 = {}
    for item in 景区数据:
        星级 = item['星级']
        星级统计[星级] = 星级统计.get(星级, 0) + 1

    统计 = {
        "总景区数": len(景区数据),
        "按星级统计": 星级统计
    }

    return jsonify(统计)

if __name__ == '__main__':
    # 启动应用前加载数据
    加载景区数据()
    print("\n使用步骤:")
    print("1.请在edge中打开: http://127.0.0.1:5000")
    print("2.点击浏览器右上角三个点打开分屏")
    print("3.在右侧搜索栏搜索打开小红书并登录")
    print("4.在地址栏点击中间的按钮：打开右侧的左侧链接")
    print("5.点击你感兴趣的景点，其会自动在右侧小红书打开")
    from waitress import serve
    serve(app, host="0.0.0.0", port=5000)
