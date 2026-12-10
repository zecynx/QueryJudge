/**
 * Demo fixture corpus for the headphone case study.
 *
 * The demo tells one story: the same ten headphone queries evaluated over
 * six rounds. Rounds 1–5 are progressively cheaper judging modes; round 6
 * is a draft recall refresh with a handful of invalidated pairs.
 *
 * Categories here are *product form* categories (head-mounted, TWS, wired,
 * gaming, bone-conduction, kids, accessories). The query category in
 * `DEMO_QUERIES` is the search taxonomy bucket used for metric rollups.
 * The cascade slice rule matches the product snapshot category, which is
 * why `DEMO_SLICE_CATEGORY` is "儿童耳机".
 */

export interface DemoQuery {
  id: string;
  text: string;
  category: string;
  queryType: string;
  frequency: number;
}

export type DemoProductCategory =
  | "头戴式耳机"
  | "真无线耳机"
  | "有线耳机"
  | "游戏耳机"
  | "骨传导耳机"
  | "儿童耳机"
  | "耳机配件";

export interface DemoProduct {
  productId: string;
  title: string;
  category: DemoProductCategory;
  price: string;
  attrs: Record<string, string>;
}

export type DemoGrade = 0 | 1 | 2 | 3;

export interface DemoRankItem {
  productId: string;
  grade: DemoGrade;
  snapshot?: { title?: string; price?: string; attrs?: Record<string, string> };
}

export interface DemoRoundPlan {
  rankings: Record<string, DemoRankItem[]>;
}

export type DemoRoundKey = "r1" | "r2" | "r3" | "r4" | "r5" | "r6";

export const DEMO_SLICE_CATEGORY = "儿童耳机" as const;

export const DEMO_QUERIES: DemoQuery[] = [
  { id: "demo-q-1", text: "无线降噪耳机", category: "头戴耳机", queryType: "product_seek", frequency: 5200 },
  { id: "demo-q-2", text: "入耳式降噪耳机", category: "真无线耳机", queryType: "product_seek", frequency: 4800 },
  { id: "demo-q-3", text: "适合小耳道的无线耳机", category: "真无线耳机", queryType: "long_tail", frequency: 900 },
  { id: "demo-q-4", text: "头戴式蓝牙耳机", category: "头戴耳机", queryType: "product_seek", frequency: 2600 },
  { id: "demo-q-5", text: "运动防水蓝牙耳机", category: "真无线耳机", queryType: "product_seek", frequency: 2100 },
  { id: "demo-q-6", text: "有线降噪耳机", category: "有线耳机", queryType: "product_seek", frequency: 1500 },
  { id: "demo-q-7", text: "游戏耳机 低延迟", category: "游戏耳机", queryType: "product_seek", frequency: 1800 },
  { id: "demo-q-8", text: "骨传导耳机 跑步", category: "骨传导耳机", queryType: "long_tail", frequency: 700 },
  { id: "demo-q-9", text: "儿童耳机 护耳", category: "儿童耳机", queryType: "long_tail", frequency: 500 },
  { id: "demo-q-10", text: "耳机替换耳罩", category: "耳机配件", queryType: "category_browse", frequency: 300 },
];

const p = (
  productId: string,
  title: string,
  category: DemoProductCategory,
  price: string,
  attrs: Record<string, string>,
): DemoProduct => ({ productId, title, category, price, attrs });

export const DEMO_PRODUCTS: DemoProduct[] = [
  // Head-mounted (16)
  p("P-H01", "声屿 H1 头戴式主动降噪耳机 蓝牙5.4 40h续航", "头戴式耳机", "899.00", { 品牌: "声屿", 佩戴: "头戴式", 降噪: "主动", 续航: "40h" }),
  p("P-H02", "静界 Q7 头戴式降噪耳机 自适应ANC", "头戴式耳机", "1299.00", { 品牌: "静界", 佩戴: "头戴式", 降噪: "自适应", 连接: "蓝牙" }),
  p("P-H03", "云听 Max 头戴蓝牙耳机 空间音频", "头戴式耳机", "699.00", { 品牌: "云听", 佩戴: "头戴式", 连接: "蓝牙", 特色: "空间音频" }),
  p("P-H04", "岚音 A5 头戴式无线耳机 轻量佩戴", "头戴式耳机", "499.00", { 品牌: "岚音", 佩戴: "头戴式", 连接: "蓝牙", 重量: "220g" }),
  p("P-H05", "极昼 Studio 头戴降噪耳机 Hi-Res", "头戴式耳机", "1599.00", { 品牌: "极昼", 佩戴: "头戴式", 降噪: "主动", 认证: "Hi-Res" }),
  p("P-H06", "声屿 H3 头戴式蓝牙耳机 60h续航", "头戴式耳机", "599.00", { 品牌: "声屿", 佩戴: "头戴式", 连接: "蓝牙", 续航: "60h" }),
  p("P-H07", "静界 Q5 头戴式耳机 混合降噪", "头戴式耳机", "999.00", { 品牌: "静界", 佩戴: "头戴式", 降噪: "混合", 连接: "蓝牙" }),
  p("P-H08", "云听 Air 头戴式无线耳机 40mm动圈", "头戴式耳机", "399.00", { 品牌: "云听", 佩戴: "头戴式", 连接: "蓝牙", 单元: "40mm" }),
  p("P-H09", "岚音 B7 头戴蓝牙耳机 低延迟", "头戴式耳机", "459.00", { 品牌: "岚音", 佩戴: "头戴式", 连接: "蓝牙", 延迟: "60ms" }),
  p("P-H10", "极昼 Lite 头戴式降噪耳机 学生款", "头戴式耳机", "299.00", { 品牌: "极昼", 佩戴: "头戴式", 降噪: "主动", 人群: "学生" }),
  p("P-H11", "声屿 H5 头戴式ANC耳机 通话降噪", "头戴式耳机", "759.00", { 品牌: "声屿", 佩戴: "头戴式", 降噪: "主动", 通话: "降噪" }),
  p("P-H12", "静界 Q9 头戴式旗舰降噪耳机 LDAC", "头戴式耳机", "1899.00", { 品牌: "静界", 佩戴: "头戴式", 降噪: "旗舰", 编码: "LDAC" }),
  p("P-H13", "云听 Pro 头戴式蓝牙耳机 佩戴检测", "头戴式耳机", "899.00", { 品牌: "云听", 佩戴: "头戴式", 连接: "蓝牙", 功能: "佩戴检测" }),
  p("P-H14", "岚音 C3 头戴式无线耳机 复古款", "头戴式耳机", "349.00", { 品牌: "岚音", 佩戴: "头戴式", 连接: "蓝牙", 风格: "复古" }),
  p("P-H15", "极昼 Max 头戴式降噪耳机 空间音频", "头戴式耳机", "1299.00", { 品牌: "极昼", 佩戴: "头戴式", 降噪: "主动", 特色: "空间音频" }),
  p("P-H16", "声屿 H7 头戴式耳机 有线无线双模", "头戴式耳机", "649.00", { 品牌: "声屿", 佩戴: "头戴式", 连接: "双模", 降噪: "主动" }),

  // True wireless (15)
  p("P-T01", "声屿 Buds 3 真无线降噪耳机 入耳式", "真无线耳机", "399.00", { 品牌: "声屿", 类型: "真无线", 降噪: "主动", 佩戴: "入耳" }),
  p("P-T02", "微声 Air 真无线蓝牙耳机 半入耳", "真无线耳机", "199.00", { 品牌: "微声", 类型: "真无线", 佩戴: "半入耳", 连接: "蓝牙" }),
  p("P-T03", "小黑豆 TWS 入耳式耳机 迷你小耳道", "真无线耳机", "159.00", { 品牌: "小黑豆", 类型: "真无线", 佩戴: "入耳", 特点: "小耳道" }),
  p("P-T04", "聆动 X1 真无线降噪耳机 42dB", "真无线耳机", "499.00", { 品牌: "聆动", 类型: "真无线", 降噪: "42dB", 佩戴: "入耳" }),
  p("P-T05", "声屿 Buds Pro 入耳式降噪耳机 LDAC", "真无线耳机", "699.00", { 品牌: "声屿", 类型: "真无线", 降噪: "主动", 编码: "LDAC" }),
  p("P-T06", "微声 Sport 运动防水蓝牙耳机 IPX7", "真无线耳机", "299.00", { 品牌: "微声", 类型: "真无线", 防水: "IPX7", 场景: "运动" }),
  p("P-T07", "小黑豆 Mini 小耳道无线耳机 超轻", "真无线耳机", "129.00", { 品牌: "小黑豆", 类型: "真无线", 特点: "小耳道", 重量: "3.8g" }),
  p("P-T08", "聆动 X3 真无线耳机 双设备连接", "真无线耳机", "349.00", { 品牌: "聆动", 类型: "真无线", 连接: "双设备", 佩戴: "入耳" }),
  p("P-T09", "声屿 Buds 4 入耳式降噪耳机 自适应", "真无线耳机", "599.00", { 品牌: "声屿", 类型: "真无线", 降噪: "自适应", 佩戴: "入耳" }),
  p("P-T10", "微声 Air2 半入耳无线耳机 通话降噪", "真无线耳机", "249.00", { 品牌: "微声", 类型: "真无线", 佩戴: "半入耳", 通话: "降噪" }),
  p("P-T11", "小黑豆 Pro 小耳道降噪耳机 舒适佩戴", "真无线耳机", "299.00", { 品牌: "小黑豆", 类型: "真无线", 降噪: "主动", 特点: "小耳道" }),
  p("P-T12", "聆动 Sport 运动蓝牙耳机 耳挂式", "真无线耳机", "259.00", { 品牌: "聆动", 类型: "真无线", 佩戴: "耳挂", 场景: "运动" }),
  p("P-T13", "声屿 Buds SE 真无线耳机 长续航", "真无线耳机", "199.00", { 品牌: "声屿", 类型: "真无线", 续航: "36h", 佩戴: "入耳" }),
  p("P-T14", "微声 Fit 入耳式运动耳机 IPX5", "真无线耳机", "189.00", { 品牌: "微声", 类型: "真无线", 防水: "IPX5", 场景: "运动" }),
  p("P-T15", "小黑豆 Air 小耳道半入耳耳机", "真无线耳机", "99.00", { 品牌: "小黑豆", 类型: "真无线", 佩戴: "半入耳", 特点: "小耳道" }),

  // Wired (10)
  p("P-W01", "声屿 W1 有线降噪耳机 3.5mm", "有线耳机", "299.00", { 品牌: "声屿", 类型: "有线", 降噪: "主动", 接口: "3.5mm" }),
  p("P-W02", "静界 W3 有线主动降噪耳机 USB-C", "有线耳机", "399.00", { 品牌: "静界", 类型: "有线", 降噪: "主动", 接口: "USB-C" }),
  p("P-W03", "云听 W5 有线HiFi耳机 可换线", "有线耳机", "259.00", { 品牌: "云听", 类型: "有线", 音质: "HiFi", 换线: "支持" }),
  p("P-W04", "岚音 W2 有线入耳式耳机 动圈", "有线耳机", "129.00", { 品牌: "岚音", 类型: "有线", 佩戴: "入耳", 单元: "动圈" }),
  p("P-W05", "极昼 W7 有线降噪耳机 麦克风", "有线耳机", "349.00", { 品牌: "极昼", 类型: "有线", 降噪: "主动", 麦克风: "有" }),
  p("P-W06", "声屿 W2 有线耳机 3.5mm 通用", "有线耳机", "89.00", { 品牌: "声屿", 类型: "有线", 接口: "3.5mm", 定位: "入门" }),
  p("P-W07", "静界 W6 有线HiFi耳机 镀银线", "有线耳机", "499.00", { 品牌: "静界", 类型: "有线", 音质: "HiFi", 线材: "镀银" }),
  p("P-W08", "云听 W8 有线降噪耳机 通话版", "有线耳机", "329.00", { 品牌: "云听", 类型: "有线", 降噪: "主动", 通话: "支持" }),
  p("P-W09", "岚音 W4 有线入耳式耳机 重低音", "有线耳机", "149.00", { 品牌: "岚音", 类型: "有线", 佩戴: "入耳", 调音: "重低音" }),
  p("P-W10", "极昼 W9 有线监听耳机 封闭式", "有线耳机", "599.00", { 品牌: "极昼", 类型: "有线", 用途: "监听", 结构: "封闭式" }),

  // Gaming (16)
  p("P-G01", "迅竞 G1 游戏耳机 2.4G无线 低延迟", "游戏耳机", "399.00", { 品牌: "迅竞", 类型: "游戏", 连接: "2.4G", 延迟: "低" }),
  p("P-G02", "迅竞 G3 电竞耳机 7.1声道 带麦", "游戏耳机", "299.00", { 品牌: "迅竞", 类型: "游戏", 声道: "7.1", 麦克风: "有" }),
  p("P-G03", "雷鸣 X1 游戏耳机 无线三模 50mm", "游戏耳机", "499.00", { 品牌: "雷鸣", 类型: "游戏", 连接: "三模", 单元: "50mm" }),
  p("P-G04", "迅竞 G5 电竞头戴耳机 RGB", "游戏耳机", "249.00", { 品牌: "迅竞", 类型: "游戏", 灯效: "RGB", 佩戴: "头戴" }),
  p("P-G05", "雷鸣 X3 游戏耳机 低延迟 2.4G", "游戏耳机", "359.00", { 品牌: "雷鸣", 类型: "游戏", 连接: "2.4G", 延迟: "低" }),
  p("P-G06", "迅竞 G7 电竞耳机 7.1环绕", "游戏耳机", "329.00", { 品牌: "迅竞", 类型: "游戏", 声道: "7.1", 佩戴: "头戴" }),
  p("P-G07", "雷鸣 X5 游戏耳机 无线版", "游戏耳机", "459.00", { 品牌: "雷鸣", 类型: "游戏", 连接: "无线", 佩戴: "头戴" }),
  p("P-G08", "迅竞 G9 游戏耳机 有线USB", "游戏耳机", "199.00", { 品牌: "迅竞", 类型: "游戏", 连接: "USB", 佩戴: "头戴" }),
  p("P-G09", "雷鸣 X7 电竞耳机 降噪麦", "游戏耳机", "429.00", { 品牌: "雷鸣", 类型: "游戏", 麦克风: "降噪", 声道: "7.1" }),
  p("P-G10", "迅竞 G11 游戏耳机 轻量 240g", "游戏耳机", "299.00", { 品牌: "迅竞", 类型: "游戏", 重量: "240g", 佩戴: "头戴" }),
  p("P-G11", "雷鸣 X9 游戏耳机 2.4G/蓝牙双模", "游戏耳机", "399.00", { 品牌: "雷鸣", 类型: "游戏", 连接: "双模", 延迟: "低" }),
  p("P-G12", "迅竞 G13 电竞耳机 7.1 虚拟环绕", "游戏耳机", "349.00", { 品牌: "迅竞", 类型: "游戏", 声道: "7.1", 佩戴: "头戴" }),
  p("P-G13", "雷鸣 X11 游戏耳机 低延迟 30ms", "游戏耳机", "369.00", { 品牌: "雷鸣", 类型: "游戏", 延迟: "30ms", 连接: "2.4G" }),
  p("P-G14", "迅竞 G15 游戏耳机 可拆卸麦", "游戏耳机", "279.00", { 品牌: "迅竞", 类型: "游戏", 麦克风: "可拆卸", 佩戴: "头戴" }),
  p("P-G15", "雷鸣 X13 电竞耳机 无线充电", "游戏耳机", "599.00", { 品牌: "雷鸣", 类型: "游戏", 充电: "无线", 声道: "7.1" }),
  p("P-G16", "迅竞 G17 游戏耳机 赛事版", "游戏耳机", "699.00", { 品牌: "迅竞", 类型: "游戏", 定位: "赛事", 延迟: "低" }),

  // Bone conduction (8)
  p("P-B01", "聆跑 B1 骨传导耳机 跑步防水 IPX8", "骨传导耳机", "599.00", { 品牌: "聆跑", 类型: "骨传导", 防水: "IPX8", 场景: "跑步" }),
  p("P-B02", "聆跑 B3 骨传导蓝牙耳机 32G内存", "骨传导耳机", "799.00", { 品牌: "聆跑", 类型: "骨传导", 内存: "32G", 连接: "蓝牙" }),
  p("P-B03", "微声 BC1 骨传导运动耳机 开放双耳", "骨传导耳机", "399.00", { 品牌: "微声", 类型: "骨传导", 佩戴: "开放", 场景: "运动" }),
  p("P-B04", "聆跑 B5 骨传导耳机 骑行跑步", "骨传导耳机", "499.00", { 品牌: "聆跑", 类型: "骨传导", 场景: "骑行", 防水: "IPX6" }),
  p("P-B05", "微声 BC3 骨传导耳机 IP67", "骨传导耳机", "299.00", { 品牌: "微声", 类型: "骨传导", 防水: "IP67", 连接: "蓝牙" }),
  p("P-B06", "聆跑 B7 骨传导运动耳机 轻量", "骨传导耳机", "359.00", { 品牌: "聆跑", 类型: "骨传导", 重量: "28g", 场景: "运动" }),
  p("P-B07", "微声 BC5 骨传导耳机 通话降噪", "骨传导耳机", "459.00", { 品牌: "微声", 类型: "骨传导", 通话: "降噪", 连接: "蓝牙" }),
  p("P-B08", "聆跑 B9 骨传导耳机 游泳版", "骨传导耳机", "899.00", { 品牌: "聆跑", 类型: "骨传导", 防水: "IPX8", 场景: "游泳" }),

  // Kids (27)
  p("P-K01", "童声 K1 儿童耳机 护耳 85dB限音", "儿童耳机", "129.00", { 品牌: "童声", 类型: "儿童", 限音: "85dB", 佩戴: "头戴" }),
  p("P-K02", "童声 K3 儿童头戴耳机 学习网课", "儿童耳机", "159.00", { 品牌: "童声", 类型: "儿童", 场景: "网课", 佩戴: "头戴" }),
  p("P-K03", "小耳朵 K1 儿童耳机 音量限制", "儿童耳机", "99.00", { 品牌: "小耳朵", 类型: "儿童", 限音: "85dB", 定位: "入门" }),
  p("P-K04", "童声 K5 儿童无线耳机 蓝牙", "儿童耳机", "199.00", { 品牌: "童声", 类型: "儿童", 连接: "蓝牙", 限音: "85dB" }),
  p("P-K05", "小耳朵 K3 儿童护耳耳机 85dB", "儿童耳机", "139.00", { 品牌: "小耳朵", 类型: "儿童", 限音: "85dB", 佩戴: "头戴" }),
  p("P-K06", "童声 K7 儿童耳机 卡通款", "儿童耳机", "119.00", { 品牌: "童声", 类型: "儿童", 风格: "卡通", 限音: "85dB" }),
  p("P-K07", "小耳朵 K5 儿童头戴耳机 轻量", "儿童耳机", "149.00", { 品牌: "小耳朵", 类型: "儿童", 重量: "120g", 佩戴: "头戴" }),
  p("P-K08", "童声 K9 儿童降噪耳机 护耳", "儿童耳机", "259.00", { 品牌: "童声", 类型: "儿童", 降噪: "主动", 限音: "85dB" }),
  p("P-K09", "小耳朵 K7 儿童耳机 网课专用", "儿童耳机", "169.00", { 品牌: "小耳朵", 类型: "儿童", 场景: "网课", 限音: "85dB" }),
  p("P-K10", "童声 K11 儿童蓝牙耳机 限音", "儿童耳机", "189.00", { 品牌: "童声", 类型: "儿童", 连接: "蓝牙", 限音: "85dB" }),
  p("P-K11", "小耳朵 K9 儿童护耳耳机 可折叠", "儿童耳机", "129.00", { 品牌: "小耳朵", 类型: "儿童", 折叠: "支持", 限音: "85dB" }),
  p("P-K12", "童声 K13 儿童耳机 有线版", "儿童耳机", "89.00", { 品牌: "童声", 类型: "儿童", 连接: "有线", 限音: "85dB" }),
  p("P-K13", "小耳朵 K11 儿童耳机 头戴式", "儿童耳机", "109.00", { 品牌: "小耳朵", 类型: "儿童", 佩戴: "头戴", 限音: "85dB" }),
  p("P-K14", "童声 K15 儿童耳机 学习款", "儿童耳机", "139.00", { 品牌: "童声", 类型: "儿童", 场景: "学习", 限音: "85dB" }),
  p("P-K15", "小耳朵 K13 儿童护耳耳机 85dB", "儿童耳机", "119.00", { 品牌: "小耳朵", 类型: "儿童", 限音: "85dB", 佩戴: "头戴" }),
  p("P-K16", "童声 K17 儿童无线耳机 护耳", "儿童耳机", "229.00", { 品牌: "童声", 类型: "儿童", 连接: "蓝牙", 限音: "85dB" }),
  p("P-K17", "小耳朵 K15 儿童耳机 轻量 可调节", "儿童耳机", "99.00", { 品牌: "小耳朵", 类型: "儿童", 重量: "110g", 调节: "支持" }),
  p("P-K18", "童声 K19 儿童降噪耳机 护耳版", "儿童耳机", "279.00", { 品牌: "童声", 类型: "儿童", 降噪: "主动", 限音: "85dB" }),
  p("P-K19", "小耳朵 K17 儿童耳机 蓝牙5.3", "儿童耳机", "199.00", { 品牌: "小耳朵", 类型: "儿童", 连接: "蓝牙5.3", 限音: "85dB" }),
  p("P-K20", "童声 K21 儿童头戴耳机 网课", "儿童耳机", "149.00", { 品牌: "童声", 类型: "儿童", 场景: "网课", 佩戴: "头戴" }),
  p("P-K21", "小耳朵 K19 儿童护耳耳机 限音", "儿童耳机", "129.00", { 品牌: "小耳朵", 类型: "儿童", 限音: "85dB", 佩戴: "头戴" }),
  p("P-K22", "童声 K23 儿童耳机 卡通护耳", "儿童耳机", "139.00", { 品牌: "童声", 类型: "儿童", 风格: "卡通", 限音: "85dB" }),
  p("P-K23", "小耳朵 K21 儿童无线耳机 85dB", "儿童耳机", "179.00", { 品牌: "小耳朵", 类型: "儿童", 连接: "蓝牙", 限音: "85dB" }),
  p("P-K24", "童声 K25 儿童耳机 可折叠", "儿童耳机", "109.00", { 品牌: "童声", 类型: "儿童", 折叠: "支持", 限音: "85dB" }),
  p("P-K25", "小耳朵 K23 儿童护耳耳机 学习版", "儿童耳机", "159.00", { 品牌: "小耳朵", 类型: "儿童", 场景: "学习", 限音: "85dB" }),
  p("P-K26", "童声 K27 儿童耳机 入耳式", "儿童耳机", "69.00", { 品牌: "童声", 类型: "儿童", 佩戴: "入耳", 限音: "85dB" }),
  p("P-K27", "小耳朵 K25 儿童头戴耳机 护耳", "儿童耳机", "149.00", { 品牌: "小耳朵", 类型: "儿童", 佩戴: "头戴", 限音: "85dB" }),

  // Accessories (8)
  p("P-A01", "声屿 替换耳罩 蛋白质皮 通用", "耳机配件", "49.00", { 品牌: "声屿", 类型: "耳罩", 材质: "蛋白质皮", 适配: "通用" }),
  p("P-A02", "静界 记忆棉耳罩 适配Q系列", "耳机配件", "69.00", { 品牌: "静界", 类型: "耳罩", 材质: "记忆棉", 适配: "Q系列" }),
  p("P-A03", "云听 替换耳罩 网布透气", "耳机配件", "39.00", { 品牌: "云听", 类型: "耳罩", 材质: "网布", 特点: "透气" }),
  p("P-A04", "岚音 耳罩套 冰感凝胶", "耳机配件", "59.00", { 品牌: "岚音", 类型: "耳罩", 材质: "凝胶", 特点: "冰感" }),
  p("P-A05", "微声 硅胶耳塞套 小耳道", "耳机配件", "29.00", { 品牌: "微声", 类型: "耳塞套", 材质: "硅胶", 特点: "小耳道" }),
  p("P-A06", "聆动 记忆棉耳塞套 降噪", "耳机配件", "35.00", { 品牌: "聆动", 类型: "耳塞套", 材质: "记忆棉", 特点: "降噪" }),
  p("P-A07", "声屿 耳机收纳包 硬壳", "耳机配件", "45.00", { 品牌: "声屿", 类型: "收纳包", 材质: "硬壳", 适配: "头戴式" }),
  p("P-A08", "迅竞 游戏耳机替换耳罩", "耳机配件", "55.00", { 品牌: "迅竞", 类型: "耳罩", 材质: "蛋白皮", 适配: "游戏耳机" }),
];

const PRODUCT_BY_ID = new Map(DEMO_PRODUCTS.map((product) => [product.productId, product]));

/** Transitional compatibility export for the old seed-rounds implementation.
 *  The six-round seed rewrite removes this in Task 3. */
export const DEMO_CASCADE_PRODUCTS: DemoProduct[] = [];

type FreshItem = readonly [string, DemoGrade];

interface RoundSpec {
  reuse: number;
  fresh: readonly FreshItem[];
  /** Reuse candidates come from the previous round instead of all history. */
  reuseFromPrevious?: boolean;
  /** When set, pick this many relevant / low-grade prior items. */
  reuseRelevant?: number;
  reuseLow?: number;
  /** Exact reused product ids; defaults to the best-graded prior items. */
  reuseIds?: readonly string[];
  /** Exact 10-id rank order; defaults to grade descending. */
  order?: readonly string[];
  /** Grade-per-rank pattern, e.g. "0212223333"; assigns products by grade. */
  gradeOrder?: string;
}

interface QueryPlanSpec {
  r1: readonly FreshItem[];
  r2: RoundSpec;
  r3: RoundSpec;
  r4: RoundSpec;
  r5: RoundSpec;
}

const q1: QueryPlanSpec = {
  r1: [
    ["P-H01", 2], ["P-A01", 0], ["P-W01", 0], ["P-W02", 0], ["P-H02", 2],
    ["P-H03", 2], ["P-H04", 2], ["P-H05", 3], ["P-T01", 3], ["P-T02", 3],
  ],
  r2: {
    reuse: 7,
    reuseIds: ["P-H05", "P-H01", "P-H02", "P-H03", "P-T01", "P-T02", "P-A01"],
    fresh: [["P-T03", 1], ["P-W03", 1], ["P-A02", 2]],
    order: ["P-H05", "P-H01", "P-T03", "P-A01", "P-W03", "P-H02", "P-H03", "P-A02", "P-T01", "P-T02"],
  },
  r3: { reuse: 8, reuseFromPrevious: true, reuseRelevant: 7, reuseLow: 1, fresh: [["P-H06", 0], ["P-W04", 0]], gradeOrder: "1202303232" },
  r4: { reuse: 3, fresh: [["P-H08", 3], ["P-H09", 2], ["P-H10", 2], ["P-H11", 1], ["P-T04", 2], ["P-T05", 3], ["P-A03", 0]], gradeOrder: "2032332313" },
  r5: { reuse: 4, fresh: [["P-H12", 3], ["P-H13", 2], ["P-H14", 2], ["P-H15", 2], ["P-T06", 3], ["P-W05", 0]] },
};

const q2: QueryPlanSpec = {
  r1: [
    ["P-T01", 2], ["P-A03", 0], ["P-A04", 0], ["P-T02", 2], ["P-T03", 2],
    ["P-T04", 2], ["P-T05", 2], ["P-T06", 3], ["P-T07", 3], ["P-T08", 3],
  ],
  r2: { reuse: 7, fresh: [["P-T09", 3], ["P-T10", 1], ["P-A05", 0]], gradeOrder: "0212223333" },
  r3: { reuse: 8, reuseFromPrevious: true, reuseRelevant: 7, reuseLow: 1, fresh: [["P-T11", 3], ["P-A06", 0]], gradeOrder: "2232033320" },
  r4: { reuse: 3, fresh: [["P-T12", 3], ["P-T13", 2], ["P-T14", 2], ["P-T15", 2], ["P-A07", 1], ["P-A08", 1], ["P-H03", 0]], gradeOrder: "1213303232" },
  r5: { reuse: 4, fresh: [["P-H04", 2], ["P-H05", 2], ["P-H06", 2], ["P-W03", 2], ["P-W04", 2], ["P-A01", 0]], gradeOrder: "0223322233" },
};

const q3: QueryPlanSpec = {
  r1: [
    ["P-A05", 0], ["P-T01", 2], ["P-A06", 2], ["P-A07", 0], ["P-A08", 0],
    ["P-T02", 2], ["P-T03", 2], ["P-T04", 2], ["P-T05", 3], ["P-T06", 3],
  ],
  r2: { reuse: 7, fresh: [["P-T07", 3], ["P-T08", 2], ["P-A03", 1]], gradeOrder: "1222222333" },
  r3: { reuse: 8, reuseFromPrevious: true, reuseRelevant: 7, reuseLow: 1, fresh: [["P-T09", 3], ["P-T10", 2]], gradeOrder: "2222123232" },
  r4: { reuse: 3, fresh: [["P-T11", 3], ["P-T12", 2], ["P-T13", 2], ["P-T14", 2], ["P-A04", 2], ["P-B01", 2], ["P-H05", 0]], gradeOrder: "3023223223" },
  r5: { reuse: 4, fresh: [["P-T15", 3], ["P-B02", 2], ["P-H06", 0], ["P-W01", 0], ["P-W02", 0], ["P-A01", 0]], gradeOrder: "0030203333" },
};

const q4: QueryPlanSpec = {
  r1: [
    ["P-G01", 0], ["P-W05", 0], ["P-H01", 2], ["P-G02", 2], ["P-H02", 2],
    ["P-H03", 2], ["P-H04", 2], ["P-H05", 2], ["P-H06", 3], ["P-H07", 3],
  ],
  r2: { reuse: 7, fresh: [["P-H08", 3], ["P-H09", 2], ["P-G03", 1]], gradeOrder: "2122222333" },
  r3: { reuse: 8, reuseFromPrevious: true, reuseRelevant: 8, reuseLow: 0, fresh: [["P-H10", 3], ["P-G04", 1]], gradeOrder: "1222333222" },
  r4: { reuse: 3, fresh: [["P-H11", 3], ["P-H12", 2], ["P-H13", 2], ["P-H14", 2], ["P-G05", 2], ["P-G06", 2], ["P-W06", 1]], gradeOrder: "1232323223" },
  r5: { reuse: 4, fresh: [["P-H15", 3], ["P-H16", 2], ["P-G07", 2], ["P-G08", 2], ["P-W07", 0], ["P-A02", 0]], gradeOrder: "2303303232" },
};

const q5: QueryPlanSpec = {
  r1: [
    ["P-A01", 0], ["P-T01", 2], ["P-A02", 0], ["P-T02", 2], ["P-T03", 2],
    ["P-T04", 2], ["P-T05", 2], ["P-T06", 2], ["P-T07", 3], ["P-T08", 3],
  ],
  r2: { reuse: 7, fresh: [["P-T09", 3], ["P-B01", 2], ["P-A03", 0]], gradeOrder: "0222222333" },
  r3: { reuse: 8, reuseFromPrevious: true, reuseRelevant: 7, reuseLow: 1, fresh: [["P-T10", 3], ["P-B02", 2]], gradeOrder: "0222223223" },
  r4: { reuse: 3, fresh: [["P-T11", 3], ["P-T12", 2], ["P-T13", 2], ["P-T14", 2], ["P-B03", 2], ["P-B04", 2], ["P-B05", 2]], gradeOrder: "2222233323" },
  r5: { reuse: 4, fresh: [["P-T15", 3], ["P-B06", 2], ["P-B07", 2], ["P-B08", 2], ["P-A04", 0], ["P-A05", 0]], gradeOrder: "0232233303" },
};

const q6: QueryPlanSpec = {
  r1: [
    ["P-H01", 0], ["P-H02", 0], ["P-W01", 2], ["P-H03", 0], ["P-H04", 0],
    ["P-W02", 2], ["P-W03", 2], ["P-W04", 2], ["P-W05", 3], ["P-W06", 3],
  ],
  r2: { reuse: 7, fresh: [["P-H05", 3], ["P-W07", 2], ["P-A07", 0]], gradeOrder: "0022222333" },
  r3: { reuse: 8, reuseFromPrevious: true, reuseRelevant: 8, reuseLow: 0, fresh: [["P-H06", 1], ["P-W08", 2]], gradeOrder: "2122232332" },
  r4: { reuse: 3, fresh: [["P-H07", 3], ["P-H08", 2], ["P-H09", 2], ["P-H10", 2], ["P-W09", 2], ["P-W10", 2], ["P-A08", 1]], gradeOrder: "2213232323" },
  r5: { reuse: 4, fresh: [["P-H11", 3], ["P-H12", 2], ["P-H13", 2], ["P-H14", 2], ["P-A01", 0], ["P-G01", 1]], gradeOrder: "2133233203" },
};

const q7: QueryPlanSpec = {
  r1: [
    ["P-A01", 0], ["P-H01", 0], ["P-H02", 0], ["P-G01", 2], ["P-G02", 2],
    ["P-G03", 2], ["P-G04", 2], ["P-G05", 2], ["P-G06", 3], ["P-G07", 3],
  ],
  r2: { reuse: 7, fresh: [["P-G08", 3], ["P-G09", 2], ["P-H03", 1]], gradeOrder: "2122222333" },
  r3: { reuse: 8, reuseFromPrevious: true, reuseRelevant: 7, reuseLow: 1, fresh: [["P-G10", 3], ["P-G11", 2]], gradeOrder: "2212222233" },
  r4: { reuse: 3, fresh: [["P-G12", 3], ["P-G13", 2], ["P-G14", 2], ["P-G15", 2], ["P-H04", 2], ["P-H05", 2], ["P-A02", 1]], gradeOrder: "1222332233" },
  r5: { reuse: 4, fresh: [["P-G16", 3], ["P-H06", 2], ["P-H07", 2], ["P-A03", 0], ["P-W01", 0], ["P-T01", 2]], gradeOrder: "0223323330" },
};

const q8: QueryPlanSpec = {
  r1: [
    ["P-H01", 0], ["P-B01", 2], ["P-H02", 0], ["P-B02", 2], ["P-B03", 2],
    ["P-B04", 2], ["P-T01", 2], ["P-T02", 2], ["P-B05", 3], ["P-B06", 3],
  ],
  r2: { reuse: 7, fresh: [["P-B07", 3], ["P-B08", 2], ["P-T03", 1]], gradeOrder: "1222222333" },
  r3: { reuse: 8, reuseFromPrevious: true, reuseRelevant: 8, reuseLow: 0, fresh: [["P-T04", 3], ["P-T05", 2]], gradeOrder: "2222323223" },
  r4: { reuse: 5, fresh: [["P-T06", 2], ["P-T07", 2], ["P-T08", 1], ["P-A03", 0], ["P-A04", 0]], gradeOrder: "0021332323" },
  r5: { reuse: 6, fresh: [["P-T09", 2], ["P-T10", 2], ["P-A05", 0], ["P-A06", 0]], gradeOrder: "2203223303" },
};

const q9: QueryPlanSpec = {
  r1: [
    ["P-A05", 0], ["P-A06", 0], ["P-H01", 0], ["P-K01", 2], ["P-K02", 2],
    ["P-K03", 2], ["P-K04", 2], ["P-K05", 2], ["P-K06", 3], ["P-K07", 3],
  ],
  r2: { reuse: 7, fresh: [["P-A07", 0], ["P-A08", 0], ["P-H02", 0]], gradeOrder: "0200222233" },
  r3: { reuse: 8, reuseFromPrevious: true, reuseRelevant: 7, reuseLow: 1, fresh: [["P-H03", 0], ["P-H04", 0]], gradeOrder: "0022230223" },
  r4: {
    reuse: 0,
    fresh: [
      ["P-K08", 3], ["P-K09", 3], ["P-K10", 2], ["P-K11", 2], ["P-K12", 2],
      ["P-K13", 2], ["P-K14", 2], ["P-K15", 2], ["P-K16", 2], ["P-K17", 0],
    ],
    gradeOrder: "0232222223",
  },
  r5: {
    reuse: 0,
    fresh: [
      ["P-K18", 3], ["P-K19", 3], ["P-K20", 2], ["P-K21", 2], ["P-K22", 2],
      ["P-K23", 2], ["P-K24", 2], ["P-K25", 2], ["P-K26", 1], ["P-K27", 0],
    ],
    gradeOrder: "2223321202",
  },
};

const q10: QueryPlanSpec = {
  r1: [
    ["P-A01", 2], ["P-H01", 0], ["P-W01", 0], ["P-T01", 0], ["P-H02", 0],
    ["P-W02", 0], ["P-T02", 0], ["P-A02", 2], ["P-A03", 3], ["P-A04", 3],
  ],
  r2: { reuse: 7, fresh: [["P-A05", 3], ["P-H03", 2], ["P-W03", 2]], gradeOrder: "0002222333" },
  r3: { reuse: 8, reuseFromPrevious: true, reuseRelevant: 7, reuseLow: 1, fresh: [["P-A06", 1], ["P-H04", 0]], gradeOrder: "0103223322" },
  r4: { reuse: 4, fresh: [["P-A07", 2], ["P-A08", 2], ["P-H05", 2], ["P-H06", 2], ["P-W04", 0], ["P-T03", 0]], gradeOrder: "2022032332" },
  r5: { reuse: 6, fresh: [["P-H07", 2], ["P-W05", 0], ["P-T04", 0], ["P-G01", 0]], gradeOrder: "0202233032" },
};

const QUERY_PLANS: Record<string, QueryPlanSpec> = {
  "demo-q-1": q1,
  "demo-q-2": q2,
  "demo-q-3": q3,
  "demo-q-4": q4,
  "demo-q-5": q5,
  "demo-q-6": q6,
  "demo-q-7": q7,
  "demo-q-8": q8,
  "demo-q-9": q9,
  "demo-q-10": q10,
};

function ranked(
  items: Array<{ productId: string; grade: DemoGrade }>,
  order?: readonly string[],
  gradeOrder?: string,
): DemoRankItem[] {
  if (order) {
    const byId = new Map(items.map((item) => [item.productId, item]));
    return order.map((productId) => {
      const item = byId.get(productId);
      if (!item) throw new Error(`fixture order references unknown product ${productId}`);
      return item;
    });
  }
  if (gradeOrder) {
    if (gradeOrder.length !== items.length) {
      throw new Error(`fixture gradeOrder must have ${items.length} entries`);
    }
    const buckets = new Map<DemoGrade, Array<{ productId: string; grade: DemoGrade }>>();
    for (const item of items) {
      const bucket = buckets.get(item.grade) ?? [];
      bucket.push(item);
      buckets.set(item.grade, bucket);
    }
    const result = [...gradeOrder].map((char) => {
      const grade = Number(char) as DemoGrade;
      const bucket = buckets.get(grade);
      const item = bucket?.shift();
      if (!item) {
        throw new Error(
          `fixture gradeOrder ${gradeOrder} needs another grade ${grade}; ` +
            `grades are ${items.map((entry) => entry.grade).join("")}`,
        );
      }
      return item;
    });
    if ([...buckets.values()].some((bucket) => bucket.length > 0)) {
      throw new Error("fixture gradeOrder did not consume every item");
    }
    return result;
  }
  return [...items].sort((a, b) => b.grade - a.grade || a.productId.localeCompare(b.productId));
}

function buildQueryPlans(spec: QueryPlanSpec): Record<DemoRoundKey, DemoRankItem[]> {
  const history = new Map<string, DemoGrade>();
  const plans = {} as Record<DemoRoundKey, DemoRankItem[]>;

  plans.r1 = spec.r1.map(([productId, grade]) => {
    history.set(productId, grade);
    return { productId, grade };
  });

  const addRound = (round: "r2" | "r3" | "r4" | "r5") => {
    const step = spec[round];
    const previous = round === "r3" ? plans.r2 : round === "r4" ? plans.r3 : plans.r4;
    const candidates =
      step.reuseFromPrevious || round === "r5"
        ? previous.map((item) => item.productId)
        : [...history.keys()];
    let reusedIds: string[];
    if (step.reuseIds) {
      reusedIds = [...step.reuseIds];
    } else if (step.reuseRelevant !== undefined || step.reuseLow !== undefined) {
      const relevant = candidates.filter((id) => (history.get(id) ?? 0) >= 2);
      const low = candidates.filter((id) => (history.get(id) ?? 0) < 2);
      reusedIds = [
        ...relevant.slice(0, step.reuseRelevant ?? 0),
        ...low.slice(0, step.reuseLow ?? 0),
      ];
    } else {
      reusedIds = candidates
        .sort((a, b) => (history.get(b) ?? 0) - (history.get(a) ?? 0) || a.localeCompare(b))
        .slice(0, step.reuse);
    }
    if (reusedIds.length !== step.reuse) {
      throw new Error(`fixture ${round} expected ${step.reuse} reused products, got ${reusedIds.length}`);
    }
    const items = [
      ...reusedIds.map((productId) => ({ productId, grade: history.get(productId)! })),
      ...step.fresh.map(([productId, grade]) => ({ productId, grade })),
    ];
    for (const [productId, grade] of step.fresh) history.set(productId, grade);
    plans[round] = ranked(items, step.order, step.gradeOrder);
  };

  addRound("r2");
  addRound("r3");
  addRound("r4");
  addRound("r5");

  plans.r6 = plans.r5.map((item) => ({ ...item }));
  return plans;
}

const ROUND_KEYS: DemoRoundKey[] = ["r1", "r2", "r3", "r4", "r5", "r6"];

export const DEMO_ROUND_PLANS: Record<DemoRoundKey, DemoRoundPlan> = ROUND_KEYS.reduce(
  (acc, round) => {
    acc[round] = { rankings: {} };
    return acc;
  },
  {} as Record<DemoRoundKey, DemoRoundPlan>,
);

for (const query of DEMO_QUERIES) {
  const spec = QUERY_PLANS[query.id];
  if (!spec) throw new Error(`missing fixture plan for ${query.id}`);
  const plans = buildQueryPlans(spec);
  for (const round of ROUND_KEYS) {
    DEMO_ROUND_PLANS[round].rankings[query.id] = plans[round];
  }
}

/** Five snapshot changes in R6: title/price shifts that invalidate the R5
 * fingerprint. Every other R6 pair is a clean reuse candidate. */
const R6_SNAPSHOTS: Record<string, Record<number, NonNullable<DemoRankItem["snapshot"]>>> = {
  "demo-q-1": { 0: { title: "声屿 H1 头戴式主动降噪耳机 蓝牙5.4 40h（2026 新版）" } },
  "demo-q-2": { 0: { price: "459.00" } },
  "demo-q-4": { 0: { title: "极昼 Max 头戴式降噪耳机 空间音频（新包装）" } },
  "demo-q-7": { 0: { price: "649.00" } },
  "demo-q-10": { 0: { title: "微声 硅胶耳塞套 小耳道（3 对装）" } },
};

for (const [queryId, overrides] of Object.entries(R6_SNAPSHOTS)) {
  const items = DEMO_ROUND_PLANS.r6.rankings[queryId];
  if (!items) throw new Error(`missing R6 ranking for ${queryId}`);
  for (const [index, snapshot] of Object.entries(overrides)) {
    const item = items[Number(index)];
    if (!item) throw new Error(`missing R6 item ${queryId}[${index}]`);
    item.snapshot = snapshot;
  }
}

/** Product form category lookup, used by the seed and invariant tests. */
export function demoProductCategory(productId: string): DemoProductCategory | undefined {
  return PRODUCT_BY_ID.get(productId)?.category;
}