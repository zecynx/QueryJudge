/**
 * Demo corpus: realistic Chinese e-commerce queries and products (fictional
 * brands). Queries span 4 categories; products carry the same category so a
 * query's recall list can be drawn from matching products.
 */
export interface DemoQuery {
  text: string;
  category: string;
  queryType: string;
  frequency: number;
}

export interface DemoProduct {
  productId: string;
  title: string;
  category: string;
  price: string;
  attrs: Record<string, string>;
}

export const DEMO_QUERIES: DemoQuery[] = [
  // 数码
  { text: "无线蓝牙耳机", category: "数码", queryType: "product_seek", frequency: 5200 },
  { text: "头戴式降噪耳机", category: "数码", queryType: "product_seek", frequency: 3100 },
  { text: "机械键盘 87键", category: "数码", queryType: "product_seek", frequency: 1800 },
  { text: "轻量化游戏鼠标", category: "数码", queryType: "product_seek", frequency: 1400 },
  { text: "移动电源 20000毫安", category: "数码", queryType: "product_seek", frequency: 2600 },
  { text: "智能手表 心率监测", category: "数码", queryType: "product_seek", frequency: 2200 },
  { text: "USB-C 扩展坞", category: "数码", queryType: "category_browse", frequency: 900 },
  // 家电
  { text: "空气炸锅 5升", category: "家电", queryType: "product_seek", frequency: 4100 },
  { text: "扫地机器人 自动集尘", category: "家电", queryType: "product_seek", frequency: 3300 },
  { text: "恒温电热水壶", category: "家电", queryType: "product_seek", frequency: 1700 },
  { text: "加湿器 家用静音", category: "家电", queryType: "product_seek", frequency: 2400 },
  { text: "IH电饭煲 4升", category: "家电", queryType: "product_seek", frequency: 1500 },
  { text: "直流变频落地扇", category: "家电", queryType: "product_seek", frequency: 1200 },
  { text: "紫外线除螨仪", category: "家电", queryType: "product_seek", frequency: 800 },
  // 服饰
  { text: "男士鹅绒羽绒服", category: "服饰", queryType: "product_seek", frequency: 3800 },
  { text: "女士双面羊绒大衣", category: "服饰", queryType: "product_seek", frequency: 2900 },
  { text: "缓震跑步鞋", category: "服饰", queryType: "product_seek", frequency: 3400 },
  { text: "男士直筒牛仔裤", category: "服饰", queryType: "product_seek", frequency: 2100 },
  { text: "加绒连帽卫衣", category: "服饰", queryType: "product_seek", frequency: 1900 },
  { text: "纯羊毛围巾 女", category: "服饰", queryType: "product_seek", frequency: 1100 },
  // 美妆
  { text: "高保湿面霜 干皮", category: "美妆", queryType: "product_seek", frequency: 3600 },
  { text: "视黄醇抗老精华", category: "美妆", queryType: "product_seek", frequency: 2800 },
  { text: "哑光口红 正红色", category: "美妆", queryType: "product_seek", frequency: 2500 },
  { text: "持妆遮瑕粉底液", category: "美妆", queryType: "product_seek", frequency: 2300 },
  { text: "防晒霜 SPF50+", category: "美妆", queryType: "product_seek", frequency: 3900 },
  { text: "玻尿酸补水面膜", category: "美妆", queryType: "product_seek", frequency: 2700 },
];

export const DEMO_PRODUCTS: DemoProduct[] = [
  // 数码
  { productId: "P1001", title: "音珀 A3 真无线蓝牙耳机 主动降噪 蓝牙5.4", category: "数码", price: "199.00", attrs: { 品牌: "音珀", 型号: "A3", 颜色: "曜石黑" } },
  { productId: "P1002", title: "音珀 H9 头戴式主动降噪耳机 40mm动圈", category: "数码", price: "399.00", attrs: { 品牌: "音珀", 型号: "H9", 佩戴方式: "头戴式" } },
  { productId: "P1003", title: "键界 K87 三模机械键盘 Gasket结构 热插拔", category: "数码", price: "349.00", attrs: { 品牌: "键界", 型号: "K87", 轴体: "线性轴" } },
  { productId: "P1004", title: "迅甲 V8 轻量化游戏鼠标 58g 无线三模", category: "数码", price: "129.00", attrs: { 品牌: "迅甲", 型号: "V8", 重量: "58g" } },
  { productId: "P1005", title: "瓦特 20000mAh 移动电源 22.5W 双向快充", category: "数码", price: "139.00", attrs: { 品牌: "瓦特", 容量: "20000mAh", 快充: "22.5W" } },
  { productId: "P1006", title: "智腕 S9 智能手表 血氧心率监测 14天续航", category: "数码", price: "599.00", attrs: { 品牌: "智腕", 型号: "S9", 续航: "14天" } },
  { productId: "P1007", title: "联拓 USB-C 八合一扩展坞 4K60Hz 投屏", category: "数码", price: "89.00", attrs: { 品牌: "联拓", 接口: "8合1", 材质: "铝合金" } },
  { productId: "P1008", title: "音珀 Air2 半入耳蓝牙耳机 通话降噪", category: "数码", price: "129.00", attrs: { 品牌: "音珀", 型号: "Air2", 颜色: "珍珠白" } },
  { productId: "P1009", title: "键界 M98 客制化机械键盘 98配列 RGB", category: "数码", price: "499.00", attrs: { 品牌: "键界", 型号: "M98", 轴体: "段落轴" } },
  { productId: "P1010", title: "迅甲 G502 有线电竞鼠标 16000DPI", category: "数码", price: "89.00", attrs: { 品牌: "迅甲", 型号: "G502", 连接: "有线" } },
  { productId: "P1011", title: "瓦特 磁吸无线充电宝 10000mAh 15W", category: "数码", price: "99.00", attrs: { 品牌: "瓦特", 容量: "10000mAh", 充电: "磁吸无线" } },
  { productId: "P1012", title: "智腕 B2 运动手环 50米防水 睡眠监测", category: "数码", price: "249.00", attrs: { 品牌: "智腕", 型号: "B2", 防水: "50米" } },
  // 家电
  { productId: "P2001", title: "厨语 AF-50 空气炸锅 5L 可视窗 免翻面", category: "家电", price: "269.00", attrs: { 品牌: "厨语", 容量: "5L", 操控: "触控" } },
  { productId: "P2002", title: "净界 S10 扫地机器人 自动集尘 激光导航", category: "家电", price: "1599.00", attrs: { 品牌: "净界", 型号: "S10", 吸力: "5000Pa" } },
  { productId: "P2003", title: "沐阳 恒温电热水壶 316不锈钢 1.5L", category: "家电", price: "129.00", attrs: { 品牌: "沐阳", 容量: "1.5L", 内胆: "316不锈钢" } },
  { productId: "P2004", title: "润屋 静音加湿器 4L 上加水 母婴适用", category: "家电", price: "159.00", attrs: { 品牌: "润屋", 容量: "4L", 噪音: "26dB" } },
  { productId: "P2005", title: "厨语 IH 电饭煲 4L 低糖模式 柴火饭", category: "家电", price: "499.00", attrs: { 品牌: "厨语", 容量: "4L", 加热: "IH电磁" } },
  { productId: "P2006", title: "风临 直流变频落地扇 32档风速 静音", category: "家电", price: "299.00", attrs: { 品牌: "风临", 电机: "直流变频", 档位: "32档" } },
  { productId: "P2007", title: "净界 紫外线除螨仪 热风除湿 大吸力", category: "家电", price: "199.00", attrs: { 品牌: "净界", 功能: "除螨杀菌", 功率: "500W" } },
  { productId: "P2008", title: "厨语 AF-35 空气炸锅 3.5L 机械旋钮款", category: "家电", price: "179.00", attrs: { 品牌: "厨语", 容量: "3.5L", 操控: "机械旋钮" } },
  { productId: "P2009", title: "净界 V8 无线吸尘器 23000Pa 除螨刷头", category: "家电", price: "899.00", attrs: { 品牌: "净界", 型号: "V8", 吸力: "23000Pa" } },
  { productId: "P2010", title: "沐阳 即热式饮水机 3秒速热 多段控温", category: "家电", price: "399.00", attrs: { 品牌: "沐阳", 加热: "即热式", 控温: "多段" } },
  { productId: "P2011", title: "润屋 无雾加湿器 冷蒸发 母婴适用 6L", category: "家电", price: "299.00", attrs: { 品牌: "润屋", 类型: "冷蒸发", 容量: "6L" } },
  { productId: "P2012", title: "风临 塔式无叶风扇 遥控款 摇头广角", category: "家电", price: "459.00", attrs: { 品牌: "风临", 类型: "塔式无叶", 控制: "遥控" } },
  // 服饰
  { productId: "P3001", title: "北屿 男士鹅绒羽绒服 800蓬 三防面料", category: "服饰", price: "899.00", attrs: { 品牌: "北屿", 填充: "鹅绒800蓬", 面料: "三防" } },
  { productId: "P3002", title: "织颜 女士双面羊绒大衣 中长款", category: "服饰", price: "1299.00", attrs: { 品牌: "织颜", 材质: "双面羊绒", 长度: "中长" } },
  { productId: "P3003", title: "跃步 缓震跑步鞋 全掌气垫 透气网面", category: "服饰", price: "399.00", attrs: { 品牌: "跃步", 缓震: "全掌气垫", 鞋面: "透气网面" } },
  { productId: "P3004", title: "蓝调 男士直筒牛仔裤 赤耳丹宁 复古", category: "服饰", price: "259.00", attrs: { 品牌: "蓝调", 版型: "直筒", 面料: "赤耳丹宁" } },
  { productId: "P3005", title: "屿岛 加绒连帽卫衣 400g重磅 情侣款", category: "服饰", price: "189.00", attrs: { 品牌: "屿岛", 克重: "400g", 款式: "连帽" } },
  { productId: "P3006", title: "织颜 纯羊毛围巾 190×35cm 礼盒装", category: "服饰", price: "159.00", attrs: { 品牌: "织颜", 材质: "纯羊毛", 尺寸: "190×35cm" } },
  { productId: "P3007", title: "北屿 三合一冲锋衣 防风防水 可拆内胆", category: "服饰", price: "699.00", attrs: { 品牌: "北屿", 结构: "三合一", 防水: "10000mm" } },
  { productId: "P3008", title: "跃步 竞速碳板跑鞋 马拉松PB款", category: "服饰", price: "899.00", attrs: { 品牌: "跃步", 碳板: "全掌碳板", 重量: "168g" } },
  { productId: "P3009", title: "蓝调 高腰阔腿牛仔裤 女 垂感", category: "服饰", price: "219.00", attrs: { 品牌: "蓝调", 版型: "阔腿", 腰型: "高腰" } },
  { productId: "P3010", title: "屿岛 摇粒绒外套 情侣款 双面穿", category: "服饰", price: "169.00", attrs: { 品牌: "屿岛", 材质: "摇粒绒", 特点: "双面穿" } },
  { productId: "P3011", title: "织颜 羊绒混纺开衫 V领 通勤", category: "服饰", price: "459.00", attrs: { 品牌: "织颜", 材质: "羊绒混纺", 领型: "V领" } },
  { productId: "P3012", title: "北屿 轻薄羽绒服 女款 90绒 可收纳", category: "服饰", price: "499.00", attrs: { 品牌: "北屿", 填充: "90白鸭绒", 特点: "可收纳" } },
  // 美妆
  { productId: "P4001", title: "肌研社 高保湿面霜 50g 神经酰胺屏障修护", category: "美妆", price: "169.00", attrs: { 品牌: "肌研社", 规格: "50g", 功效: "保湿修护" } },
  { productId: "P4002", title: "时光肌 视黄醇抗老精华 30ml 淡纹紧致", category: "美妆", price: "329.00", attrs: { 品牌: "时光肌", 规格: "30ml", 成分: "视黄醇" } },
  { productId: "P4003", title: "绯色 哑光口红 #01 正红色 持久不脱色", category: "美妆", price: "199.00", attrs: { 品牌: "绯色", 色号: "#01正红", 质地: "哑光" } },
  { productId: "P4004", title: "无瑕 持妆遮瑕粉底液 30ml 油皮亲妈", category: "美妆", price: "259.00", attrs: { 品牌: "无瑕", 规格: "30ml", 妆效: "持妆哑光" } },
  { productId: "P4005", title: "屿光 水感防晒霜 SPF50+ PA++++ 清爽", category: "美妆", price: "119.00", attrs: { 品牌: "屿光", 防晒指数: "SPF50+ PA++++", 质地: "水感" } },
  { productId: "P4006", title: "肌研社 玻尿酸补水面膜 25ml×10片", category: "美妆", price: "99.00", attrs: { 品牌: "肌研社", 规格: "25ml×10片", 成分: "玻尿酸" } },
  { productId: "P4007", title: "时光肌 玻色因修护面霜 50g 紧致淡纹", category: "美妆", price: "459.00", attrs: { 品牌: "时光肌", 规格: "50g", 成分: "玻色因" } },
  { productId: "P4008", title: "绯色 丝绒唇釉 #03 豆沙色 雾面", category: "美妆", price: "179.00", attrs: { 品牌: "绯色", 色号: "#03豆沙", 质地: "丝绒雾面" } },
  { productId: "P4009", title: "无瑕 养肤气垫粉底 含替换装 自然色", category: "美妆", price: "219.00", attrs: { 品牌: "无瑕", 规格: "15g+替换装", 色号: "自然色" } },
  { productId: "P4010", title: "屿光 清爽控油防晒乳 SPF50+ 油皮适用", category: "美妆", price: "139.00", attrs: { 品牌: "屿光", 防晒指数: "SPF50+", 肤质: "油皮" } },
  { productId: "P4011", title: "肌研社 烟酰胺提亮精华 30ml 均匀肤色", category: "美妆", price: "189.00", attrs: { 品牌: "肌研社", 规格: "30ml", 成分: "烟酰胺" } },
  { productId: "P4012", title: "时光肌 多肽紧致眼霜 15g 淡化黑眼圈", category: "美妆", price: "269.00", attrs: { 品牌: "时光肌", 规格: "15g", 成分: "多肽" } },
];

/**
 * Cascade-round-only products. They never enter the shared category pools
 * used by rounds 1–3, so the two cascade rounds can draw fresh
 * (query, product) pairs without colliding with active gold labels.
 *
 * Per category: index 0 is the baseline-only product (round 4); indices 1–3
 * are regression-only products (round 5).
 */
export const DEMO_CASCADE_PRODUCTS: DemoProduct[] = [
  // 数码
  { productId: "P1013", title: "音珀 Max 头戴式蓝牙耳机 空间音频 60小时续航", category: "数码", price: "699.00", attrs: { 品牌: "音珀", 型号: "Max", 续航: "60小时" } },
  { productId: "P1014", title: "键界 K68 机械键盘 68键 三模热插拔", category: "数码", price: "299.00", attrs: { 品牌: "键界", 型号: "K68", 配列: "68键" } },
  { productId: "P1015", title: "迅甲 M3 无线办公鼠标 静音 人体工学", category: "数码", price: "79.00", attrs: { 品牌: "迅甲", 型号: "M3", 特点: "静音" } },
  { productId: "P1016", title: "智腕 GT 智能手表 户外运动 双频GPS", category: "数码", price: "899.00", attrs: { 品牌: "智腕", 型号: "GT", 定位: "双频GPS" } },
  // 家电
  { productId: "P2013", title: "厨语 AF-60 空气炸锅 6L 蒸汽嫩烤", category: "家电", price: "329.00", attrs: { 品牌: "厨语", 型号: "AF-60", 容量: "6L" } },
  { productId: "P2014", title: "净界 X20 扫地机器人 自清洁基站 热风烘干", category: "家电", price: "2499.00", attrs: { 品牌: "净界", 型号: "X20", 基站: "自清洁" } },
  { productId: "P2015", title: "沐阳 恒温电热水瓶 5L 除氯", category: "家电", price: "259.00", attrs: { 品牌: "沐阳", 容量: "5L", 功能: "除氯" } },
  { productId: "P2016", title: "润屋 蒸发式加湿器 8L 智能恒湿", category: "家电", price: "399.00", attrs: { 品牌: "润屋", 容量: "8L", 类型: "蒸发式" } },
  // 服饰
  { productId: "P3013", title: "北屿 轻量鹅绒羽绒服 650蓬 可打包", category: "服饰", price: "699.00", attrs: { 品牌: "北屿", 填充: "鹅绒650蓬", 特点: "可打包" } },
  { productId: "P3014", title: "织颜 双面呢大衣 羊毛混纺 短款", category: "服饰", price: "899.00", attrs: { 品牌: "织颜", 材质: "羊毛混纺", 长度: "短款" } },
  { productId: "P3015", title: "跃步 缓震健步鞋 宽楦 透气", category: "服饰", price: "299.00", attrs: { 品牌: "跃步", 鞋型: "宽楦", 功能: "缓震" } },
  { productId: "P3016", title: "蓝调 直筒牛仔裤 弹力 深蓝", category: "服饰", price: "229.00", attrs: { 品牌: "蓝调", 版型: "直筒", 颜色: "深蓝" } },
  // 美妆
  { productId: "P4013", title: "肌研社 神经酰胺面霜 80g 修护屏障", category: "美妆", price: "219.00", attrs: { 品牌: "肌研社", 规格: "80g", 成分: "神经酰胺" } },
  { productId: "P4014", title: "时光肌 A醇精华 30ml 缓释配方", category: "美妆", price: "369.00", attrs: { 品牌: "时光肌", 规格: "30ml", 成分: "A醇" } },
  { productId: "P4015", title: "绯色 丝绒口红 #05 枫叶红", category: "美妆", price: "189.00", attrs: { 品牌: "绯色", 色号: "#05", 质地: "丝绒" } },
  { productId: "P4016", title: "屿光 轻透防晒乳 SPF50+ 50ml", category: "美妆", price: "129.00", attrs: { 品牌: "屿光", 防晒指数: "SPF50+", 规格: "50ml" } },
];
