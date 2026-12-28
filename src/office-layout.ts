// 数据驱动家具配置、默认布局 JSON、本地持久化（localStorage）、POI 锚点绑定与 A* 导航网格构建
// - 所有核心与装饰家具均以 { id, itemId, gridX, gridY, rotation, seatIndex? } 记录
// - 交互锚点（工位落座/站位、咖啡吧台、打印机、沙发、饮水机）相对家具坐标自动跟随移动
// - 退出装修模式时重建 96×54（10×10px 单元格）A* 寻路网格，零穿墙、零卡死

import {
  GRID_COLS,
  GRID_ROWS,
  SCENE_H,
  SCENE_W,
  TILE_SIZE,
  type ContactShadowShape,
} from "./office-atlas";

export type FacingDir = "down" | "up" | "left" | "right";
export type RotationDeg = 0 | 90 | 180 | 270;
export type FurnitureLayer = "rug" | "floor" | "wall";
export type FurnitureCategory = "workstation" | "facility" | "lounge" | "decor";
export type AwayAction = "coffee" | "sofa" | "stretch" | "browse" | "printer";
export type PoiZone = "coffee" | "print" | "lounge" | "cooler" | "aisle";

export interface RelativePoiTemplate {
  suffix: string;
  zone: PoiZone;
  /** 相对于家具网格包围盒中心 (cx, bottomY) 的像素偏移 */
  dx: number;
  dy: number;
  approachDx?: number;
  approachDy?: number;
  facing: FacingDir;
  action: AwayAction;
  bubbles: string[];
  dur: [number, number];
  seated?: boolean;
  weightOnline: number;
  weightLimited: number;
  weightLow: number;
}

export interface FurnitureCatalogItem {
  itemId: string;
  label: string;
  category: FurnitureCategory;
  frameId: string;
  /** 90°/270° 旋转时可切换到专属竖向切片（如横隔板 <-> 竖隔板） */
  altFrameId?: string;
  /** 占格宽高（20×20px 瓦片） */
  tileW: number;
  tileH: number;
  /** 90°/270° 时是否互换占格宽高 */
  swapDimsOnRotate?: boolean;
  layer: FurnitureLayer;
  blocksWalk: boolean;
  isWorkstation?: boolean;
  /** 绘制时的垂直微调（像素），让精灵底边精准贴齐网格底边 */
  offsetY?: number;
  /** 底部接触阴影形态（桌/书架/沙发/花箱用圆角矩形 rect，花盆/圆桌/落地灯/桶用椭圆 ellipse） */
  shadowShape?: ContactShadowShape;
  /** 底部接触阴影水平半宽占精灵宽度比例（默认约 0.45） */
  shadowWidthRatio?: number;
  /** 是否在 DIY 物件栏显示供用户新增摆放 */
  inPalette?: boolean;
  /** 是否允许在 DIY 模式被删除（工位不可删，保证 21 席位契约完整） */
  deletable?: boolean;
  /** 暗色模式是否散发暖色灯晕 */
  warmLight?: boolean;
  /** 随家具移动的交互锚点模板 */
  pois?: RelativePoiTemplate[];
  /** 壁挂件：绘制时补 1–3px 贴墙投影（SPEC §14.3） */
  wallMount?: boolean;
  /** 靠墙落地件（灭火器/饮水机等）：补贴墙轻投影 */
  wallLean?: boolean;
  /** 过道孤立摆件：叠暖色温蒙版与略降对比，融入开放工位区 */
  warmSceneTint?: boolean;
}

export interface PlacedFurniture {
  id: string;
  itemId: string;
  gridX: number;
  gridY: number;
  rotation: RotationDeg;
  seatIndex?: number;
}

export interface DerivedSeat {
  seatIndex: number;
  itemId: string;
  furnitureId: string;
  side: "north" | "south";
  seatX: number;
  seatY: number;
  standX: number;
  standY: number;
  facing: FacingDir;
  deskBottomY: number;
}

export interface DerivedPoi {
  id: string;
  zone: PoiZone;
  x: number;
  y: number;
  approach?: [number, number];
  facing: FacingDir;
  action: AwayAction;
  bubbles: string[];
  dur: [number, number];
  seated?: boolean;
  weightOnline: number;
  weightLimited: number;
  weightLow: number;
}

export interface ManagerOfficeConfig {
  id: "mgr-codex" | "mgr-muse" | "mgr-grok" | "mgr-antigravity";
  atlasPrefix: "codex" | "muse" | "grok" | "antigravity";
  name: string;
  roomX0: number;
  roomX1: number;
  cx: number;
  deskAnchorX: number;
  deskAnchorY: number;
  plaqueY: number;
}

/** 主管室内家具/主管桌整体上移，避免下沿压玻璃隔断（SPEC §14.3 #5，12–20px） */
export const MANAGER_INTERIOR_Y_NUDGE = -16;

/** 玻璃隔断前景裁切区（与 REF-08 底图对齐，用于中层之上、窗光之下叠加） */
export const GLASS_PARTITION_RECT = { x0: 19, y0: 157, x1: 728, y1: 226 } as const;

export interface ManagerDoorSpec {
  id: ManagerOfficeConfig["id"];
  managerIndex: number;
  /** 门扇可视矩形（对齐 office-bg.jpg 实绘木门） */
  x0: number;
  x1: number;
  cx: number;
  yTop: number;
  yBottom: number;
  /** 门底脚基准线，用于与小人统一 Y-Sort */
  footY: number;
  /** 玩家手动开关门点击热区（门格整格） */
  hitRect: { x: number; y: number; w: number; h: number };
  /** 对应 10×10px A* 导航网格门格区间（含闭区间） */
  navCol0: number;
  navCol1: number;
  navRow0: number;
  navRow1: number;
  /** 室内门槛入口点与室外过道入口点（用于寻路与自动开门检测） */
  innerThresholdY: number;
  outerThresholdY: number;
}

// 严格对齐 office-bg.jpg (960×540) 中 4 间主管室左侧实绘木门坐标
export const MANAGER_DOOR_SPECS: readonly ManagerDoorSpec[] = [
  {
    id: "mgr-codex",
    managerIndex: 0,
    x0: 27,
    x1: 62,
    cx: 45,
    yTop: 171,
    yBottom: 223,
    footY: 224,
    hitRect: { x: 24, y: 168, w: 40, h: 60 },
    navCol0: 3,
    navCol1: 5,
    navRow0: 16,
    navRow1: 22,
    innerThresholdY: 155,
    outerThresholdY: 235,
  },
  {
    id: "mgr-muse",
    managerIndex: 1,
    x0: 202,
    x1: 240,
    cx: 221,
    yTop: 171,
    yBottom: 223,
    footY: 224,
    hitRect: { x: 200, y: 168, w: 42, h: 60 },
    navCol0: 20,
    navCol1: 23,
    navRow0: 16,
    navRow1: 22,
    innerThresholdY: 155,
    outerThresholdY: 235,
  },
  {
    id: "mgr-grok",
    managerIndex: 2,
    x0: 379,
    x1: 417,
    cx: 398,
    yTop: 171,
    yBottom: 223,
    footY: 224,
    hitRect: { x: 377, y: 168, w: 42, h: 60 },
    navCol0: 38,
    navCol1: 41,
    navRow0: 16,
    navRow1: 22,
    innerThresholdY: 155,
    outerThresholdY: 235,
  },
  {
    id: "mgr-antigravity",
    managerIndex: 3,
    x0: 556,
    x1: 594,
    cx: 575,
    yTop: 171,
    yBottom: 223,
    footY: 224,
    hitRect: { x: 554, y: 168, w: 42, h: 60 },
    navCol0: 56,
    navCol1: 59,
    navRow0: 16,
    navRow1: 22,
    innerThresholdY: 155,
    outerThresholdY: 235,
  },
];

// 严格对齐 REF-08-empty-background 裁剪至 960×540 后的 4 间玻璃经理室坐标
export const MANAGER_OFFICES: readonly ManagerOfficeConfig[] = [
  {
    id: "mgr-codex",
    atlasPrefix: "codex",
    name: "Codex",
    roomX0: 19,
    roomX1: 193,
    cx: 106,
    deskAnchorX: 106,
    deskAnchorY: 147,
    plaqueY: 70,
  },
  {
    id: "mgr-muse",
    atlasPrefix: "muse",
    name: "Muse",
    roomX0: 193,
    roomX1: 372,
    cx: 282,
    deskAnchorX: 282,
    deskAnchorY: 147,
    plaqueY: 70,
  },
  {
    id: "mgr-grok",
    atlasPrefix: "grok",
    name: "Grok",
    roomX0: 372,
    roomX1: 549,
    cx: 460,
    deskAnchorX: 460,
    deskAnchorY: 147,
    plaqueY: 70,
  },
  {
    id: "mgr-antigravity",
    atlasPrefix: "antigravity",
    name: "Anti-Gravity",
    roomX0: 549,
    roomX1: 728,
    cx: 638,
    deskAnchorX: 638,
    deskAnchorY: 147,
    plaqueY: 70,
  },
];

export function isManagerInteriorFurnitureItem(item: PlacedFurniture): boolean {
  if (item.id.startsWith("mgr")) return true;
  return item.gridY >= 5 && item.gridY <= 7 && item.gridX >= 1 && item.gridX <= 35;
}

// ---------- 家具图集目录（全量映射自 REF-05 & REF-04 切片） ----------
export const FURNITURE_CATALOG: Record<string, FurnitureCatalogItem> = {
  // ===== 工位与办公桌 =====
  cubicle_sage: {
    itemId: "cubicle_sage",
    label: "鼠尾草工位",
    category: "workstation",
    frameId: "cubicle_sage",
    tileW: 3,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    isWorkstation: true,
    offsetY: 2,
    inPalette: false,
    deletable: false,
  },
  desk_north: {
    itemId: "desk_north",
    label: "北向办公桌",
    category: "workstation",
    frameId: "desk_north",
    tileW: 3,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    isWorkstation: true,
    offsetY: 2,
    inPalette: false,
    deletable: false,
  },
  desk_wood: {
    itemId: "desk_wood",
    label: "原木工位",
    category: "workstation",
    frameId: "desk_wood",
    tileW: 3,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    isWorkstation: true,
    offsetY: 2,
    inPalette: false,
    deletable: false,
  },
  desk_modern: {
    itemId: "desk_modern",
    label: "双屏工位",
    category: "workstation",
    frameId: "desk_modern",
    tileW: 3,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    isWorkstation: true,
    offsetY: 2,
    inPalette: false,
    deletable: false,
  },
  desk_study: {
    itemId: "desk_study",
    label: "书桌工位",
    category: "workstation",
    frameId: "desk_study",
    tileW: 3,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    isWorkstation: true,
    offsetY: 2,
    inPalette: false,
    deletable: false,
  },
  desk_dev: {
    itemId: "desk_dev",
    label: "开发工位",
    category: "workstation",
    frameId: "desk_dev",
    tileW: 3,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    isWorkstation: true,
    offsetY: 4,
    inPalette: false,
    deletable: false,
  },
  cubicle_corner: {
    itemId: "cubicle_corner",
    label: "转角工位",
    category: "workstation",
    frameId: "cubicle_corner",
    tileW: 4,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 3,
    inPalette: true,
    deletable: true,
  },

  // ===== 隔板 =====
  partition_wide: {
    itemId: "partition_wide",
    label: "鼠尾草隔板",
    category: "decor",
    frameId: "partition_wide",
    altFrameId: "partition_sage",
    tileW: 3,
    tileH: 1,
    swapDimsOnRotate: true,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    inPalette: true,
    deletable: true,
  },
  partition_sage: {
    itemId: "partition_sage",
    label: "竖向隔板",
    category: "decor",
    frameId: "partition_sage",
    altFrameId: "partition_wide",
    tileW: 1,
    tileH: 2,
    swapDimsOnRotate: true,
    layer: "floor",
    blocksWalk: true,
    offsetY: 4,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.34,
    inPalette: false,
    deletable: true,
  },

  // ===== 设施与电器（咖啡机 / 打印机 / 档案柜 / 饮水机） =====
  coffee_bar: {
    itemId: "coffee_bar",
    label: "意式咖啡吧",
    category: "facility",
    frameId: "coffee_bar",
    tileW: 4,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "rect",
    shadowWidthRatio: 0.48,
    inPalette: true,
    deletable: true,
    pois: [
      {
        suffix: "left",
        zone: "coffee",
        dx: -16,
        dy: 14,
        facing: "up",
        action: "coffee",
        bubbles: ["咖啡时间", "萃杯美式", "续杯回血"],
        dur: [6500, 11000],
        weightOnline: 2.0,
        weightLimited: 1.8,
        weightLow: 5.0,
      },
      {
        suffix: "right",
        zone: "coffee",
        dx: 16,
        dy: 14,
        facing: "up",
        action: "coffee",
        bubbles: ["来杯拿铁", "加份浓缩", "补咖啡因"],
        dur: [6200, 10500],
        weightOnline: 1.8,
        weightLimited: 1.6,
        weightLow: 4.8,
      },
    ],
  },
  vending_snacks: {
    itemId: "vending_snacks",
    label: "零食冷柜",
    category: "facility",
    frameId: "vending_snacks",
    tileW: 2,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "rect",
    shadowWidthRatio: 0.46,
    inPalette: true,
    deletable: true,
    pois: [
      {
        suffix: "snack",
        zone: "coffee",
        dx: 0,
        dy: 14,
        facing: "up",
        action: "coffee",
        bubbles: ["挑个小零食", "电量告急", "闻着真香"],
        dur: [5600, 9200],
        weightOnline: 1.4,
        weightLimited: 2.2,
        weightLow: 4.0,
      },
    ],
  },
  printer_large: {
    itemId: "printer_large",
    label: "大型复印机",
    category: "facility",
    frameId: "printer_large",
    tileW: 3,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "rect",
    shadowWidthRatio: 0.5,
    inPalette: true,
    deletable: true,
    pois: [
      {
        suffix: "print",
        zone: "print",
        dx: 0,
        dy: 14,
        facing: "up",
        action: "printer",
        bubbles: ["打印文档", "取一下资料"],
        dur: [5200, 8800],
        weightOnline: 2.6,
        weightLimited: 0.7,
        weightLow: 0.6,
      },
    ],
  },
  printer_compact: {
    itemId: "printer_compact",
    label: "办公打印机",
    category: "facility",
    frameId: "printer_compact",
    tileW: 2,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    inPalette: true,
    deletable: true,
    pois: [
      {
        suffix: "print",
        zone: "print",
        dx: 0,
        dy: 14,
        facing: "up",
        action: "printer",
        bubbles: ["复印中", "装订材料"],
        dur: [5000, 8200],
        weightOnline: 2.2,
        weightLimited: 0.7,
        weightLow: 0.5,
      },
    ],
  },
  file_cabinet: {
    itemId: "file_cabinet",
    label: "档案柜",
    category: "facility",
    frameId: "file_cabinet",
    tileW: 2,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "rect",
    shadowWidthRatio: 0.44,
    inPalette: true,
    deletable: true,
    pois: [
      {
        suffix: "files",
        zone: "print",
        dx: 0,
        dy: 14,
        facing: "up",
        action: "browse",
        bubbles: ["查个档案", "翻翻资料"],
        dur: [5200, 8600],
        weightOnline: 1.8,
        weightLimited: 0.8,
        weightLow: 0.6,
      },
    ],
  },
  water_cooler: {
    itemId: "water_cooler",
    label: "饮水机",
    category: "facility",
    frameId: "water_cooler",
    tileW: 1,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.48,
    wallLean: true,
    inPalette: true,
    deletable: true,
    pois: [
      {
        suffix: "water",
        zone: "cooler",
        dx: 16,
        dy: 0,
        facing: "left",
        action: "coffee",
        bubbles: ["接杯温水", "润润喉"],
        dur: [4600, 7600],
        weightOnline: 1.5,
        weightLimited: 1.2,
        weightLow: 1.5,
      },
    ],
  },
  bin_recycle: {
    itemId: "bin_recycle",
    label: "回收桶",
    category: "facility",
    frameId: "bin_recycle",
    tileW: 1,
    tileH: 1,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.46,
    inPalette: false,
    deletable: true,
  },
  bin_trash: {
    itemId: "bin_trash",
    label: "废纸篓",
    category: "facility",
    frameId: "bin_trash",
    tileW: 1,
    tileH: 1,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.46,
    inPalette: false,
    deletable: true,
  },

  // ===== 休息区与茶水间（沙发 / 扶手椅 / 圆桌 / 茶几 / 落地灯 / 地毯 / 书柜） =====
  sofa_terracotta: {
    itemId: "sofa_terracotta",
    label: "陶土沙发",
    category: "lounge",
    frameId: "sofa_terracotta",
    tileW: 4,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "rect",
    shadowWidthRatio: 0.5,
    inPalette: true,
    deletable: true,
    pois: [
      {
        suffix: "seat_l",
        zone: "lounge",
        dx: -14,
        dy: -2,
        approachDx: -14,
        approachDy: 14,
        facing: "down",
        action: "sofa",
        bubbles: ["摸鱼中", "沙发真软"],
        dur: [8500, 14500],
        seated: true,
        weightOnline: 1.1,
        weightLimited: 4.5,
        weightLow: 1.6,
      },
      {
        suffix: "seat_r",
        zone: "lounge",
        dx: 14,
        dy: -2,
        approachDx: 14,
        approachDy: 14,
        facing: "down",
        action: "sofa",
        bubbles: ["限额歇会儿", "充会儿电"],
        dur: [8500, 14500],
        seated: true,
        weightOnline: 1.1,
        weightLimited: 4.5,
        weightLow: 1.5,
      },
    ],
  },
  sofa_sage: {
    itemId: "sofa_sage",
    label: "鼠尾草沙发",
    category: "lounge",
    frameId: "sofa_sage",
    tileW: 4,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "rect",
    shadowWidthRatio: 0.5,
    inPalette: true,
    deletable: true,
    pois: [
      {
        suffix: "seat",
        zone: "lounge",
        dx: 0,
        dy: -2,
        approachDx: 0,
        approachDy: -16,
        facing: "down",
        action: "sofa",
        bubbles: ["放空一下", "摸鱼真快乐"],
        dur: [8500, 14000],
        seated: true,
        weightOnline: 1.0,
        weightLimited: 4.2,
        weightLow: 1.4,
      },
    ],
  },
  armchair_beige: {
    itemId: "armchair_beige",
    label: "单人扶手椅",
    category: "lounge",
    frameId: "armchair_beige",
    tileW: 2,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    inPalette: true,
    deletable: true,
    pois: [
      {
        suffix: "arm",
        zone: "lounge",
        dx: 0,
        dy: 0,
        approachDx: 18,
        approachDy: 4,
        facing: "right",
        action: "sofa",
        bubbles: ["歇口小气", "读会儿书"],
        dur: [8000, 13000],
        seated: true,
        weightOnline: 0.9,
        weightLimited: 3.8,
        weightLow: 1.4,
      },
    ],
  },
  bistro_set: {
    itemId: "bistro_set",
    label: "咖啡圆桌组",
    category: "lounge",
    frameId: "bistro_set",
    tileW: 4,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.45,
    inPalette: true,
    deletable: true,
    pois: [
      {
        suffix: "bistro",
        zone: "coffee",
        dx: -24,
        dy: 2,
        approachDx: -30,
        approachDy: 14,
        facing: "right",
        action: "coffee",
        bubbles: ["喝口热咖", "坐会儿歇歇"],
        dur: [7200, 12000],
        seated: true,
        weightOnline: 1.3,
        weightLimited: 2.3,
        weightLow: 4.0,
      },
    ],
  },
  table_glass: {
    itemId: "table_glass",
    label: "玻璃茶几",
    category: "lounge",
    frameId: "table_glass",
    tileW: 3,
    tileH: 1,
    layer: "floor",
    blocksWalk: true,
    offsetY: 4,
    inPalette: true,
    deletable: true,
  },
  rug_terracotta: {
    itemId: "rug_terracotta",
    label: "编织地毯",
    category: "lounge",
    frameId: "rug_terracotta",
    tileW: 5,
    tileH: 3,
    layer: "rug",
    blocksWalk: false,
    offsetY: 2,
    inPalette: true,
    deletable: true,
  },
  rug_round: {
    itemId: "rug_round",
    label: "圆形地毯",
    category: "lounge",
    frameId: "rug_round",
    tileW: 3,
    tileH: 2,
    layer: "rug",
    blocksWalk: false,
    offsetY: 2,
    inPalette: true,
    deletable: true,
  },
  floor_lamp: {
    itemId: "floor_lamp",
    label: "暖光落地灯",
    category: "lounge",
    frameId: "floor_lamp",
    tileW: 1,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.42,
    warmLight: true,
    inPalette: true,
    deletable: true,
  },
  bookshelf: {
    itemId: "bookshelf",
    label: "橡木书架",
    category: "lounge",
    frameId: "bookshelf",
    tileW: 2,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    inPalette: true,
    deletable: true,
  },
  bookshelf_2: {
    itemId: "bookshelf_2",
    label: "图书柜",
    category: "lounge",
    frameId: "bookshelf_2",
    tileW: 2,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    inPalette: false,
    deletable: true,
  },
  arcade: {
    itemId: "arcade",
    label: "复古街机",
    category: "lounge",
    frameId: "arcade",
    tileW: 2,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    warmLight: true,
    inPalette: true,
    deletable: true,
  },

  // ===== 绿植、宠物与装饰 =====
  plant_monstera: {
    itemId: "plant_monstera",
    label: "龟背竹",
    category: "decor",
    frameId: "plant_monstera",
    tileW: 1,
    tileH: 1,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.34,
    inPalette: true,
    deletable: true,
  },
  plant_tree: {
    itemId: "plant_tree",
    label: "高大盆树",
    category: "decor",
    frameId: "plant_tree",
    tileW: 2,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.34,
    inPalette: true,
    deletable: true,
  },
  plant_fiddle: {
    itemId: "plant_fiddle",
    label: "琴叶榕",
    category: "decor",
    frameId: "plant_fiddle",
    tileW: 1,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.34,
    inPalette: true,
    deletable: true,
  },
  plant_fern: {
    itemId: "plant_fern",
    label: "蕨类盆栽",
    category: "decor",
    frameId: "plant_fern",
    tileW: 1,
    tileH: 1,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.32,
    inPalette: true,
    deletable: true,
  },
  flower_box: {
    itemId: "flower_box",
    label: "郁金香花箱",
    category: "decor",
    frameId: "flower_box",
    tileW: 2,
    tileH: 1,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "rect",
    shadowWidthRatio: 0.46,
    inPalette: true,
    deletable: true,
  },
  cat_bed: {
    itemId: "cat_bed",
    label: "橘猫窝",
    category: "decor",
    frameId: "cat_bed",
    tileW: 2,
    tileH: 1,
    layer: "floor",
    blocksWalk: false,
    offsetY: 4,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.46,
    inPalette: true,
    deletable: true,
  },
  fire_extinguisher: {
    itemId: "fire_extinguisher",
    label: "灭火器",
    category: "decor",
    frameId: "fire_extinguisher",
    tileW: 1,
    tileH: 1,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "ellipse",
    shadowWidthRatio: 0.42,
    wallLean: true,
    inPalette: false,
    deletable: true,
  },

  // ===== 墙面装饰（不占地面寻路） =====
  corkboard: {
    itemId: "corkboard",
    label: "软木公告栏",
    category: "decor",
    frameId: "corkboard",
    tileW: 2,
    tileH: 2,
    layer: "wall",
    blocksWalk: false,
    offsetY: 0,
    wallMount: true,
    inPalette: false,
    deletable: true,
  },
  clock_wood: {
    itemId: "clock_wood",
    label: "挂钟",
    category: "decor",
    frameId: "clock_wood",
    tileW: 1,
    tileH: 1,
    layer: "wall",
    blocksWalk: false,
    offsetY: 0,
    wallMount: true,
    inPalette: false,
    deletable: true,
  },
  ac_unit: {
    itemId: "ac_unit",
    label: "壁挂空调",
    category: "decor",
    frameId: "ac_unit",
    tileW: 2,
    tileH: 1,
    layer: "wall",
    blocksWalk: false,
    offsetY: 0,
    wallMount: true,
    inPalette: false,
    deletable: true,
  },
  calendar: {
    itemId: "calendar",
    label: "墙面日历",
    category: "decor",
    frameId: "calendar",
    tileW: 1,
    tileH: 1,
    layer: "wall",
    blocksWalk: false,
    offsetY: 0,
    inPalette: false,
    deletable: true,
  },
  poster_green: {
    itemId: "poster_green",
    label: "风景挂画",
    category: "decor",
    frameId: "poster_green",
    tileW: 1,
    tileH: 2,
    layer: "wall",
    blocksWalk: false,
    offsetY: -10,
    wallMount: true,
    inPalette: false,
    deletable: true,
  },
  whiteboard: {
    itemId: "whiteboard",
    label: "斜放白板",
    category: "decor",
    frameId: "whiteboard",
    tileW: 2,
    tileH: 2,
    layer: "floor",
    blocksWalk: true,
    offsetY: 2,
    shadowShape: "rect",
    shadowWidthRatio: 0.42,
    warmSceneTint: true,
    inPalette: false,
    deletable: true,
  },
};

export const DIY_PALETTE_ITEMS: readonly string[] = [
  "coffee_bar",
  "printer_large",
  "sofa_terracotta",
  "sofa_sage",
  "armchair_beige",
  "bistro_set",
  "partition_wide",
  "plant_monstera",
  "plant_tree",
  "flower_box",
  "bookshelf",
  "water_cooler",
  "floor_lamp",
  "cat_bed",
  "arcade",
];

// 计算旋转后的实际瓦片宽高与精灵帧 ID
export function getEffectiveDimensions(itemId: string, rotation: RotationDeg): {
  w: number;
  h: number;
  frameId: string;
  flipX: boolean;
} {
  const spec = FURNITURE_CATALOG[itemId];
  if (!spec) return { w: 1, h: 1, frameId: itemId, flipX: false };
  const quarter = rotation === 90 || rotation === 270;
  const w = quarter && spec.swapDimsOnRotate ? spec.tileH : spec.tileW;
  const h = quarter && spec.swapDimsOnRotate ? spec.tileW : spec.tileH;
  const frameId = quarter && spec.altFrameId ? spec.altFrameId : spec.frameId;
  const flipX = rotation === 180 || rotation === 270;
  return { w, h, frameId, flipX };
}

export function getFurnitureAnchor(item: PlacedFurniture): { x: number; y: number; wPx: number; hPx: number } {
  const spec = FURNITURE_CATALOG[item.itemId];
  const { w, h } = getEffectiveDimensions(item.itemId, item.rotation);
  const wPx = w * TILE_SIZE;
  const hPx = h * TILE_SIZE;
  const x = item.gridX * TILE_SIZE + wPx / 2;
  let y = (item.gridY + h) * TILE_SIZE + (spec?.offsetY ?? 0);
  if (isManagerInteriorFurnitureItem(item)) {
    y += MANAGER_INTERIOR_Y_NUDGE;
  }
  return { x, y, wPx, hPx };
}

// ---------- 默认办公室布局 JSON（4 经理室装饰 + 21 工位 + 打印区 + 咖啡角 + 休息区 + 绿植隔板） ----------
export function createDefaultLayout(): PlacedFurniture[] {
  return [
    // ===== 21 个物理工位（均衡分布于 6 组开放工位：4+4+4 + 4+3+2 = 21 席，支持单件自由拖拽！） =====
    // Pod 0（上左 2×2）
    { id: "ws-0",  itemId: "desk_north",   gridX: 4,  gridY: 13, rotation: 0,   seatIndex: 0 },
    { id: "ws-1",  itemId: "desk_study",   gridX: 7,  gridY: 13, rotation: 0,   seatIndex: 2 },
    { id: "ws-2",  itemId: "cubicle_sage", gridX: 4,  gridY: 15, rotation: 180, seatIndex: 1 },
    { id: "ws-3",  itemId: "cubicle_sage", gridX: 7,  gridY: 15, rotation: 180, seatIndex: 3 },

    // Pod 1（上中 2×2）
    { id: "ws-4",  itemId: "desk_north",   gridX: 14, gridY: 13, rotation: 0,   seatIndex: 4 },
    { id: "ws-5",  itemId: "desk_study",   gridX: 17, gridY: 13, rotation: 0,   seatIndex: 6 },
    { id: "ws-6",  itemId: "cubicle_sage", gridX: 14, gridY: 15, rotation: 180, seatIndex: 5 },
    { id: "ws-7",  itemId: "cubicle_sage", gridX: 17, gridY: 15, rotation: 180, seatIndex: 7 },

    // Pod 2（上右 2×2）
    { id: "ws-8",  itemId: "desk_study",   gridX: 24, gridY: 13, rotation: 0,   seatIndex: 8 },
    { id: "ws-9",  itemId: "desk_north",   gridX: 27, gridY: 13, rotation: 0,   seatIndex: 10 },
    { id: "ws-10", itemId: "cubicle_sage", gridX: 24, gridY: 15, rotation: 180, seatIndex: 9 },
    { id: "ws-11", itemId: "cubicle_sage", gridX: 27, gridY: 15, rotation: 180, seatIndex: 11 },

    // Pod 3（下左 2×2）
    { id: "ws-12", itemId: "desk_north",   gridX: 4,  gridY: 19, rotation: 0,   seatIndex: 12 },
    { id: "ws-13", itemId: "desk_study",   gridX: 7,  gridY: 19, rotation: 0,   seatIndex: 14 },
    { id: "ws-14", itemId: "cubicle_sage", gridX: 4,  gridY: 21, rotation: 180, seatIndex: 13 },
    { id: "ws-15", itemId: "cubicle_sage", gridX: 7,  gridY: 21, rotation: 180, seatIndex: 15 },

    // Pod 4（下中 3 联南向工位 + 北侧鼠尾草隔板 & 郁金香花箱）
    { id: "ws-16", itemId: "cubicle_sage", gridX: 13, gridY: 21, rotation: 180, seatIndex: 16 },
    { id: "ws-17", itemId: "cubicle_sage", gridX: 16, gridY: 21, rotation: 180, seatIndex: 17 },
    { id: "ws-18", itemId: "cubicle_sage", gridX: 19, gridY: 21, rotation: 180, seatIndex: 18 },
    { id: "part-pod4-a", itemId: "partition_wide", gridX: 13, gridY: 20, rotation: 0 },
    { id: "part-pod4-b", itemId: "partition_wide", gridX: 16, gridY: 20, rotation: 0 },
    { id: "part-pod4-c", itemId: "partition_wide", gridX: 19, gridY: 20, rotation: 0 },
    { id: "flw-pod4",    itemId: "flower_box",     gridX: 16, gridY: 19, rotation: 0 },

    // Pod 5（下右 1×2）
    { id: "ws-19", itemId: "desk_north",   gridX: 25, gridY: 19, rotation: 0,   seatIndex: 19 },
    { id: "ws-20", itemId: "cubicle_sage", gridX: 25, gridY: 21, rotation: 180, seatIndex: 20 },

    // 绿植茶水补给角 & 独立隔板（右侧主走廊旁，方便测试拖拽旋转）
    { id: "part-nook",   itemId: "partition_sage", gridX: 30, gridY: 19, rotation: 0 },
    { id: "plant-nook",  itemId: "plant_tree",     gridX: 31, gridY: 19, rotation: 0 },
    { id: "cooler-nook", itemId: "water_cooler",   gridX: 33, gridY: 20, rotation: 0 },
    { id: "books-nook",  itemId: "bookshelf",      gridX: 31, gridY: 21, rotation: 0 },
    { id: "aisle-board", itemId: "whiteboard",     gridX: 29, gridY: 17, rotation: 0 },

    // ===== 左侧靠墙设施与绿植 =====
    { id: "plant-l1",  itemId: "plant_monstera",    gridX: 1, gridY: 12, rotation: 0 },
    { id: "fire-l1",   itemId: "fire_extinguisher", gridX: 1, gridY: 14, rotation: 0 },
    { id: "bin-l1",    itemId: "bin_trash",         gridX: 1, gridY: 18, rotation: 0 },
    { id: "cooler-l1", itemId: "water_cooler",      gridX: 1, gridY: 20, rotation: 0 },
    { id: "plant-l2",  itemId: "plant_fern",        gridX: 1, gridY: 24, rotation: 0 },
    { id: "fire-mid",  itemId: "fire_extinguisher", gridX: 35, gridY: 12, rotation: 0 },

    // ===== 4 间经理玻璃室内的书架与绿植（左右对称，围绕 REF-07 主管行政桌） =====
    { id: "mgr0-book",  itemId: "bookshelf",      gridX: 1,  gridY: 5, rotation: 0 },
    { id: "mgr0-plant", itemId: "plant_monstera", gridX: 8,  gridY: 6, rotation: 0 },
    { id: "mgr1-bin",   itemId: "bin_trash",      gridX: 10, gridY: 6, rotation: 0 },
    { id: "mgr1-plant", itemId: "plant_fiddle",   gridX: 17, gridY: 5, rotation: 0 },
    { id: "mgr2-book",  itemId: "bookshelf_2",    gridX: 19, gridY: 5, rotation: 0 },
    { id: "mgr2-plant", itemId: "plant_monstera", gridX: 26, gridY: 6, rotation: 0 },
    { id: "mgr3-book",  itemId: "bookshelf",      gridX: 28, gridY: 5, rotation: 0 },
    { id: "mgr3-plant", itemId: "plant_fiddle",   gridX: 35, gridY: 5, rotation: 0 },

    // ===== 右上角打印区（墙面公告栏/钟/空调 + 双复印机 + 回收桶 + 档案柜） =====
    { id: "print-cork",  itemId: "corkboard",       gridX: 38, gridY: 2, rotation: 0 },
    { id: "print-clock", itemId: "clock_wood",      gridX: 41, gridY: 2, rotation: 0 },
    { id: "print-ac",    itemId: "ac_unit",         gridX: 44, gridY: 2, rotation: 0 },
    { id: "print-big",   itemId: "printer_large",   gridX: 38, gridY: 5, rotation: 0 },
    { id: "print-small", itemId: "printer_compact", gridX: 41, gridY: 5, rotation: 0 },
    { id: "print-bin",   itemId: "bin_recycle",     gridX: 43, gridY: 6, rotation: 0 },
    { id: "print-cab",   itemId: "file_cabinet",    gridX: 45, gridY: 5, rotation: 0 },

    // ===== 右侧咖啡角（意式咖啡吧 + 零食冷柜 + 咖啡圆桌椅组） =====
    { id: "cafe-bar",    itemId: "coffee_bar",     gridX: 40, gridY: 11, rotation: 0 },
    { id: "cafe-vend",   itemId: "vending_snacks", gridX: 44, gridY: 11, rotation: 0 },
    { id: "cafe-bistro", itemId: "bistro_set",     gridX: 40, gridY: 15, rotation: 0 },

    // ===== 右下角休息区（编织地毯 + 陶土沙发 + 鼠尾草沙发 + 扶手椅 + 茶几 + 落地灯 + 书架 + 橘猫窝 + 绿植） =====
    { id: "lounge-rug",    itemId: "rug_terracotta",  gridX: 40, gridY: 21, rotation: 0 },
    { id: "lounge-poster", itemId: "poster_green",    gridX: 41, gridY: 18, rotation: 0 },
    { id: "lounge-lamp",   itemId: "floor_lamp",      gridX: 39, gridY: 19, rotation: 0 },
    { id: "lounge-sofa1",  itemId: "sofa_terracotta", gridX: 40, gridY: 19, rotation: 0 },
    { id: "lounge-book",   itemId: "bookshelf_2",     gridX: 45, gridY: 19, rotation: 0 },
    { id: "lounge-arm",    itemId: "armchair_beige",  gridX: 37, gridY: 22, rotation: 0 },
    { id: "lounge-table",  itemId: "table_glass",     gridX: 41, gridY: 22, rotation: 0 },
    { id: "lounge-sofa2",  itemId: "sofa_sage",       gridX: 40, gridY: 24, rotation: 0 },
    { id: "lounge-cat",    itemId: "cat_bed",         gridX: 44, gridY: 22, rotation: 0 },
    { id: "lounge-plant",  itemId: "plant_monstera",  gridX: 45, gridY: 24, rotation: 0 },
  ];
}

// ---------- 本地持久化（localStorage） ----------
const STORAGE_KEY = "swarm_office_diy_layout_v1";

interface StoredLayoutPayload {
  version: 1;
  items: PlacedFurniture[];
}

export function loadSavedLayout(): PlacedFurniture[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultLayout();
    const parsed = JSON.parse(raw) as Partial<StoredLayoutPayload>;
    if (parsed?.version !== 1 || !Array.isArray(parsed.items)) {
      return createDefaultLayout();
    }
    const valid = parsed.items.filter(
      (it): it is PlacedFurniture =>
        Boolean(
          it &&
            typeof it.id === "string" &&
            typeof it.itemId === "string" &&
            FURNITURE_CATALOG[it.itemId] &&
            Number.isInteger(it.gridX) &&
            Number.isInteger(it.gridY) &&
            (it.rotation === 0 || it.rotation === 90 || it.rotation === 180 || it.rotation === 270),
        ),
    );
    // 校验 21 工位席位完整（避免损坏存档破坏 21 账号展示）
    const seatIndices = new Set(valid.filter((i) => typeof i.seatIndex === "number").map((i) => i.seatIndex));
    if (seatIndices.size < 21) {
      return createDefaultLayout();
    }
    return valid;
  } catch {
    return createDefaultLayout();
  }
}

export function saveLayoutToStorage(items: readonly PlacedFurniture[]): void {
  try {
    const payload: StoredLayoutPayload = { version: 1, items: items.map((x) => ({ ...x })) };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 忽略隐私模式/存储空间异常
  }
}

export function resetLayoutStorage(): PlacedFurniture[] {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  return createDefaultLayout();
}

// ---------- 建筑墙体与 DIY 放置合法性判定（20×20px 瓦片网格） ----------
// 返回指定 20px 瓦片 (gx, gy) 是否为 REF-08 建筑不可摆放区域
export function isArchitecturalBlockedTile(gx: number, gy: number, layer: FurnitureLayer): boolean {
  if (gx < 1 || gx > GRID_COLS - 2 || gy < 1 || gy > GRID_ROWS - 2) return true;

  if (layer === "wall") {
    // 墙面装饰仅限制在室内有效范围
    return gx < 1 || gx > GRID_COLS - 2 || gy < 1 || gy > 24;
  }

  // 顶部外墙与经理室窗墙（gy = 0..4）
  if (gy <= 4) return true;

  // 4 间经理室玻璃隔断带（x=19..728 -> gx=1..36, gy=8..11；gy=8 为玻璃横条核心行）
  if (gx <= 36 && gy >= 8 && gy <= 11) return true;

  // 经理室内部中央主管办公桌预留禁放区（保护 4 位主管精灵不被覆盖）
  if (gy >= 5 && gy <= 7) {
    // Codex(gx 3..6), Muse(gx 12..15), Grok(gx 21..24), Anti-Gravity(gx 30..33)
    if ((gx >= 3 && gx <= 6) || (gx >= 12 && gx <= 15) || (gx >= 21 && gx <= 24) || (gx >= 30 && gx <= 33)) {
      return true;
    }
    // 经理室之间的竖墙
    if (gx === 9 || gx === 18 || gx === 27 || gx === 36) return true;
  }

  // 右侧打印区与咖啡角之间的隔墙（gx >= 39, gy = 9..10）
  if (gx >= 39 && gy >= 9 && gy <= 10) return true;
  // 打印区/咖啡角左上短柱（gx = 36, gy = 5..11）
  if (gx === 36 && gy >= 5 && gy <= 11) return true;

  // 咖啡角与休息区之间的隔墙（gx >= 39, gy = 17..18）
  if (gx >= 39 && gy >= 17 && gy <= 18) return true;

  // 休息区左侧竖隔墙（gx = 36, gy = 21..25）
  if (gx === 36 && gy >= 21 && gy <= 25) return true;

  return false;
}

export function canPlaceFurniture(
  items: readonly PlacedFurniture[],
  itemId: string,
  gridX: number,
  gridY: number,
  rotation: RotationDeg,
  ignoreId?: string,
): boolean {
  const spec = FURNITURE_CATALOG[itemId];
  if (!spec) return false;
  const { w, h } = getEffectiveDimensions(itemId, rotation);

  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      if (isArchitecturalBlockedTile(gridX + dx, gridY + dy, spec.layer)) {
        return false;
      }
    }
  }

  // 同层碰撞检测（rug 层可位于 floor 物件下方，wall 层互不遮挡）
  for (const other of items) {
    if (other.id === ignoreId) continue;
    const oSpec = FURNITURE_CATALOG[other.itemId];
    if (!oSpec || oSpec.layer !== spec.layer) continue;
    const od = getEffectiveDimensions(other.itemId, other.rotation);
    const overlap =
      gridX < other.gridX + od.w &&
      gridX + w > other.gridX &&
      gridY < other.gridY + od.h &&
      gridY + h > other.gridY;
    if (overlap) return false;
  }

  return true;
}

// ---------- 从家具 JSON 自动推导 21 工位席位与交互 POI ----------
// 均衡占座顺序：21 账号时满编不留空位
const SEAT_FILL_ORDER: readonly number[] = [
  0, 4, 8, 12, 17, 19,
  1, 5, 9, 13, 16, 20,
  2, 6, 10, 14, 18,
  3, 7, 11, 15,
];

export function deriveSeatsFromLayout(items: readonly PlacedFurniture[]): DerivedSeat[] {
  const byRawIndex = new Map<number, DerivedSeat>();

  for (const item of items) {
    if (typeof item.seatIndex !== "number") continue;
    const { x, y, hPx } = getFurnitureAnchor(item);
    // rotation 0/90 = 北排面朝下（人坐桌后），180/270 = 南排面朝上（人坐桌前看屏幕）
    const isNorth = item.rotation === 0 || item.rotation === 90;
    const side: "north" | "south" = isNorth ? "north" : "south";
    const seatX = x;
    const seatY = isNorth ? y - hPx + 14 : y + 10;
    const standX = x;
    const standY = isNorth ? Math.max(242, y - hPx - 10) : Math.min(SCENE_H - 26, y + 26);

    byRawIndex.set(item.seatIndex, {
      seatIndex: item.seatIndex,
      itemId: item.itemId,
      furnitureId: item.id,
      side,
      seatX,
      seatY,
      standX,
      standY,
      facing: isNorth ? "down" : "up",
      deskBottomY: y,
    });
  }

  const ordered: DerivedSeat[] = [];
  for (const rawIdx of SEAT_FILL_ORDER) {
    const found = byRawIndex.get(rawIdx);
    if (found) ordered.push(found);
  }
  // 兜底：若有额外 seatIndex 也纳入
  for (const [idx, seat] of byRawIndex) {
    if (!SEAT_FILL_ORDER.includes(idx)) ordered.push(seat);
  }
  return ordered;
}

export function derivePoisFromLayout(items: readonly PlacedFurniture[]): DerivedPoi[] {
  const list: DerivedPoi[] = [];

  for (const item of items) {
    const spec = FURNITURE_CATALOG[item.itemId];
    if (!spec?.pois?.length) continue;
    const { x, y } = getFurnitureAnchor(item);
    const flip = item.rotation === 180 || item.rotation === 270 ? -1 : 1;

    for (const tpl of spec.pois) {
      const px = Math.max(24, Math.min(SCENE_W - 24, x + tpl.dx * flip));
      const py = Math.max(92, Math.min(SCENE_H - 24, y + tpl.dy));
      const approach: [number, number] | undefined =
        tpl.approachDx !== undefined && tpl.approachDy !== undefined
          ? [
              Math.max(24, Math.min(SCENE_W - 24, x + tpl.approachDx * flip)),
              Math.max(92, Math.min(SCENE_H - 24, y + tpl.approachDy)),
            ]
          : undefined;
      list.push({
        id: `${item.id}_${tpl.suffix}`,
        zone: tpl.zone,
        x: px,
        y: py,
        approach,
        facing: tpl.facing,
        action: tpl.action,
        bubbles: tpl.bubbles,
        dur: tpl.dur,
        seated: tpl.seated,
        weightOnline: tpl.weightOnline,
        weightLimited: tpl.weightLimited,
        weightLow: tpl.weightLow,
      });
    }
  }

  // 固定两个主过道伸懒腰点位
  list.push(
    {
      id: "aisle_stretch_1",
      zone: "aisle",
      x: 230,
      y: 360,
      facing: "down",
      action: "stretch",
      bubbles: ["伸个懒腰", "活动筋骨"],
      dur: [4500, 7200],
      weightOnline: 1.2,
      weightLimited: 1.6,
      weightLow: 1.0,
    },
    {
      id: "aisle_stretch_2",
      zone: "aisle",
      x: 412,
      y: 360,
      facing: "down",
      action: "stretch",
      bubbles: ["站会儿透气", "看看同事"],
      dur: [4500, 7200],
      weightOnline: 1.1,
      weightLimited: 1.5,
      weightLow: 1.0,
    },
  );

  return list;
}

// ---------- 动态 10×10px A* 导航网格（96×54） ----------
export const NAV_CELL = 10;
export const NAV_W = Math.floor(SCENE_W / NAV_CELL); // 96
export const NAV_H = Math.floor(SCENE_H / NAV_CELL); // 54

export interface NavGrid {
  blocked: Uint8Array;
  cost: Uint8Array;
}

export function buildNavGridFromLayout(items: readonly PlacedFurniture[]): NavGrid {
  const blocked = new Uint8Array(NAV_W * NAV_H);
  const cost = new Uint8Array(NAV_W * NAV_H);
  cost.fill(10);

  const markRect = (x0: number, y0: number, x1: number, y1: number) => {
    const gx0 = Math.max(0, Math.floor(x0 / NAV_CELL));
    const gy0 = Math.max(0, Math.floor(y0 / NAV_CELL));
    const gx1 = Math.min(NAV_W - 1, Math.floor((x1 - 1) / NAV_CELL));
    const gy1 = Math.min(NAV_H - 1, Math.floor((y1 - 1) / NAV_CELL));
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        blocked[gy * NAV_W + gx] = 1;
      }
    }
  };

  // 外墙边界（匹配 REF-08 960×540 木框）
  markRect(0, 0, SCENE_W, 20);
  markRect(0, SCENE_H - 22, SCENE_W, SCENE_H);
  markRect(0, 0, 18, SCENE_H);
  markRect(SCENE_W - 18, 0, SCENE_W, SCENE_H);

  // 顶部 4 间玻璃经理办公室（含玻璃隔断，至 y=232）
  markRect(0, 0, 732, 232);

  // 打印区顶部砖墙
  markRect(732, 0, SCENE_W, 88);

  // 打印区与咖啡角之间隔墙（保留左侧 x=732..780 宽 48px 通道！）
  markRect(780, 178, SCENE_W, 228);

  // 咖啡角与休息区之间隔墙（保留左侧 x=732..780 宽 48px 通道！）
  markRect(780, 348, SCENE_W, 398);

  // 休息区左侧下方短墙（y=424..540，留出 y=350..424 宽敞入口）
  markRect(720, 424, 744, SCENE_H);

  // 依据当前 JSON 布局阻挡所有 blocksWalk 家具占格
  for (const item of items) {
    const spec = FURNITURE_CATALOG[item.itemId];
    if (!spec || !spec.blocksWalk) continue;
    const { w, h } = getEffectiveDimensions(item.itemId, item.rotation);
    const x0 = item.gridX * TILE_SIZE + 2;
    const y0 = item.gridY * TILE_SIZE + 2;
    const x1 = (item.gridX + w) * TILE_SIZE - 2;
    const y1 = (item.gridY + h) * TILE_SIZE - 2;
    markRect(x0, y0, x1, y1);

    // 南向工位前方转椅区微增软通行权重（不阻断路径），让路过同事自然走过道中央不穿椅子
    if (typeof item.seatIndex === "number" && (item.rotation === 180 || item.rotation === 270)) {
      const cgx0 = Math.max(0, Math.floor((item.gridX * TILE_SIZE + 6) / NAV_CELL));
      const cgx1 = Math.min(NAV_W - 1, Math.floor(((item.gridX + w) * TILE_SIZE - 6) / NAV_CELL));
      const cgy0 = Math.max(0, Math.floor(((item.gridY + h) * TILE_SIZE) / NAV_CELL));
      const cgy1 = Math.min(NAV_H - 1, Math.floor(((item.gridY + h) * TILE_SIZE + 16) / NAV_CELL));
      for (let gy = cgy0; gy <= cgy1; gy++) {
        for (let gx = cgx0; gx <= cgx1; gx++) {
          const idx = gy * NAV_W + gx;
          if (!blocked[idx]) cost[idx] = Math.max(cost[idx], 26);
        }
      }
    }
  }

  // 贴近障碍物边缘微增通行代价，使员工自然沿过道中央漫步
  for (let gy = 1; gy < NAV_H - 1; gy++) {
    for (let gx = 1; gx < NAV_W - 1; gx++) {
      const idx = gy * NAV_W + gx;
      if (blocked[idx]) continue;
      if (blocked[idx - 1] || blocked[idx + 1] || blocked[idx - NAV_W] || blocked[idx + NAV_W]) {
        cost[idx] = 16;
      }
    }
  }

  return { blocked, cost };
}

/**
 * 游戏模式：解锁经理室内地板（y=110..159）并保留玻璃隔断墙（y=160..229）阻挡，
 * 四扇木门格默认保持阻挡（closed: cost=Infinity），由门状态机按开/关门增量放行或封锁。
 */
export function applyGamePlayerNavOverrides(
  grid: NavGrid,
  items: readonly PlacedFurniture[],
): void {
  const clearRect = (x0: number, y0: number, x1: number, y1: number) => {
    const gx0 = Math.max(0, Math.floor(x0 / NAV_CELL));
    const gy0 = Math.max(0, Math.floor(y0 / NAV_CELL));
    const gx1 = Math.min(NAV_W - 1, Math.floor((x1 - 1) / NAV_CELL));
    const gy1 = Math.min(NAV_H - 1, Math.floor((y1 - 1) / NAV_CELL));
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const idx = gy * NAV_W + gx;
        grid.blocked[idx] = 0;
        grid.cost[idx] = 10;
      }
    }
  };

  const blockRect = (x0: number, y0: number, x1: number, y1: number) => {
    const gx0 = Math.max(0, Math.floor(x0 / NAV_CELL));
    const gy0 = Math.max(0, Math.floor(y0 / NAV_CELL));
    const gx1 = Math.min(NAV_W - 1, Math.floor((x1 - 1) / NAV_CELL));
    const gy1 = Math.min(NAV_H - 1, Math.floor((y1 - 1) / NAV_CELL));
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        grid.blocked[gy * NAV_W + gx] = 1;
      }
    }
  };

  // 1. 仅开放四间经理室内部木地板（y=110..159），玻璃隔断（y=160..229）保持阻挡
  for (const mgr of MANAGER_OFFICES) {
    clearRect(mgr.roomX0 + 8, 110, mgr.roomX1 - 6, 160);
    // 主管行政办公桌占格（保留桌后 y=110..129 与桌前 y=150..159 通道，方便主角起身绕桌走出）
    blockRect(mgr.deskAnchorX - 32, 132, mgr.deskAnchorX + 32, 148);
  }

  // 2. 四间经理室之间的竖隔墙与左右外框墙
  for (let i = 0; i < MANAGER_OFFICES.length - 1; i++) {
    const boundary = MANAGER_OFFICES[i].roomX1;
    blockRect(boundary - 3, 100, boundary + 3, 230);
  }
  blockRect(0, 0, 26, 232);
  blockRect(722, 0, 734, 232);
  // 玻璃隔断整条封锁（y=160..229，仅门状态机在放行期增量解锁对应门格）
  blockRect(19, 160, 732, 230);
  // 玻璃墙外侧贴门槛过道（y=230..239，原基础网格因 y=232 占用了 gy=23 行）对主角开放以便顺畅进出四扇门
  clearRect(26, 230, 732, 240);

  // 3. 经理室内家具碰撞（同步应用 MANAGER_INTERIOR_Y_NUDGE，不误堵门内通道）
  for (const item of items) {
    if (!isManagerInteriorFurnitureItem(item)) continue;
    const spec = FURNITURE_CATALOG[item.itemId];
    if (!spec?.blocksWalk) continue;
    const { w, h } = getEffectiveDimensions(item.itemId, item.rotation);
    const x0 = item.gridX * TILE_SIZE + 2;
    const y0 = Math.max(96, item.gridY * TILE_SIZE + MANAGER_INTERIOR_Y_NUDGE + 2);
    const x1 = (item.gridX + w) * TILE_SIZE - 2;
    const y1 = Math.max(y0 + 8, (item.gridY + h) * TILE_SIZE + MANAGER_INTERIOR_Y_NUDGE - 2);
    blockRect(x0, y0, x1, y1);
  }
}

function toNavCell(v: number, max: number): number {
  return Math.max(0, Math.min(max - 1, Math.floor(v / NAV_CELL)));
}

function navCellCenter(c: number): number {
  return c * NAV_CELL + NAV_CELL / 2;
}

function nearestWalkable(grid: NavGrid, gx: number, gy: number): [number, number] | null {
  if (!grid.blocked[gy * NAV_W + gx]) return [gx, gy];
  for (let r = 1; r <= 7; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const nx = gx + dx;
        const ny = gy + dy;
        if (nx >= 0 && nx < NAV_W && ny >= 0 && ny < NAV_H && !grid.blocked[ny * NAV_W + nx]) {
          return [nx, ny];
        }
      }
    }
  }
  return null;
}

/**
 * 动态 A* 寻路：若目标完全被家具堵死则返回 null（员工原地安全待机不穿墙、不卡死）。
 */
export function findNavPath(
  grid: NavGrid,
  startX: number,
  startY: number,
  goalX: number,
  goalY: number,
): Array<[number, number]> | null {
  const start = nearestWalkable(grid, toNavCell(startX, NAV_W), toNavCell(startY, NAV_H));
  const goal = nearestWalkable(grid, toNavCell(goalX, NAV_W), toNavCell(goalY, NAV_H));
  if (!start || !goal) return null;

  const [sx, sy] = start;
  const [ex, ey] = goal;
  if (sx === ex && sy === ey) {
    return [[goalX, goalY]];
  }

  const total = NAV_W * NAV_H;
  const startIdx = sy * NAV_W + sx;
  const goalIdx = ey * NAV_W + ex;

  const gScore = new Int32Array(total);
  gScore.fill(1_000_000_000);
  const fScore = new Int32Array(total);
  fScore.fill(1_000_000_000);
  const cameFrom = new Int32Array(total);
  cameFrom.fill(-1);
  const closed = new Uint8Array(total);

  const heap: number[] = [startIdx];
  gScore[startIdx] = 0;
  fScore[startIdx] = (Math.abs(ex - sx) + Math.abs(ey - sy)) * 10;

  const heapPush = (idx: number) => {
    heap.push(idx);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (fScore[heap[p]] <= fScore[heap[i]]) break;
      const tmp = heap[p];
      heap[p] = heap[i];
      heap[i] = tmp;
      i = p;
    }
  };

  const heapPop = (): number => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      const n = heap.length;
      while (true) {
        let best = i;
        const l = i * 2 + 1;
        const r = l + 1;
        if (l < n && fScore[heap[l]] < fScore[heap[best]]) best = l;
        if (r < n && fScore[heap[r]] < fScore[heap[best]]) best = r;
        if (best === i) break;
        const tmp = heap[i];
        heap[i] = heap[best];
        heap[best] = tmp;
        i = best;
      }
    }
    return top;
  };

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  let found = false;
  while (heap.length > 0) {
    const cur = heapPop();
    if (closed[cur]) continue;
    if (cur === goalIdx) {
      found = true;
      break;
    }
    closed[cur] = 1;
    const cx = cur % NAV_W;
    const cy = Math.floor(cur / NAV_W);

    for (let d = 0; d < 4; d++) {
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (nx < 0 || nx >= NAV_W || ny < 0 || ny >= NAV_H) continue;
      const nIdx = ny * NAV_W + nx;
      if (closed[nIdx] || grid.blocked[nIdx]) continue;
      const tentative = gScore[cur] + grid.cost[nIdx];
      if (tentative < gScore[nIdx]) {
        cameFrom[nIdx] = cur;
        gScore[nIdx] = tentative;
        fScore[nIdx] = tentative + (Math.abs(ex - nx) + Math.abs(ey - ny)) * 10;
        heapPush(nIdx);
      }
    }
  }

  if (!found) return null;

  const rawCells: Array<[number, number]> = [];
  let p = goalIdx;
  while (p !== -1) {
    rawCells.push([p % NAV_W, Math.floor(p / NAV_W)]);
    if (p === startIdx) break;
    p = cameFrom[p];
  }
  rawCells.reverse();

  const pts: Array<[number, number]> = [];
  for (let i = 1; i < rawCells.length; i++) {
    const prev = rawCells[i - 1];
    const cur = rawCells[i];
    const next = rawCells[i + 1];
    if (next) {
      const dx1 = cur[0] - prev[0];
      const dy1 = cur[1] - prev[1];
      const dx2 = next[0] - cur[0];
      const dy2 = next[1] - cur[1];
      if (dx1 === dx2 && dy1 === dy2) continue;
    }
    pts.push([navCellCenter(cur[0]), navCellCenter(cur[1])]);
  }
  if (pts.length > 0) {
    pts[pts.length - 1] = [goalX, goalY];
  } else {
    pts.push([goalX, goalY]);
  }
  return pts;
}
