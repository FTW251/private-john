// 办公室视图 v3：PixiJS 引擎渲染（参考 GitHub 上 OfficeAI / Office Claws 等
// 「AI agent 变办公室员工」项目的做法：PixiJS 场景图 + 分层精灵 + 状态机）。
// - 背景层 / 影子层 / 员工层（按纵深排序）/ 名牌气泡层，60fps ticker
// - 8 帧走路循环与位移绑定，脚不打滑；统一脚底锚点 + 地面影子，人物不漂移
// - steering 转向（加速/弧线拐弯/到点减速）、过道路点、员工避让
// - 打字帧循环、呼吸挤压、眨眼、随机相位；阳光尘埃粒子、鼠标视差
import "pixi.js/unsafe-eval";
import {
  Application,
  Assets,
  Container,
  Graphics,
  Sprite,
  Text,
  TextStyle,
  Texture,
} from "pixi.js";

export type OfficePresence = "online" | "low" | "limited" | "offline" | "unknown";

export interface OfficeAgentInput {
  key: string;
  providerId: string;
  uuid: string;
  name: string;
  providerName: string;
  presence: OfficePresence;
  presenceLabel: string;
  unread: number;
  active: boolean;
}

const WORLD_W = 2288;
const WORLD_H = 1088;
const SEATS: Array<[number, number]> = [
  [35, 19.5], [41, 20], [48.5, 21], [56, 22], [64, 23], [73, 24], [82.5, 25], [91.5, 26],
  [15, 47], [25.5, 48.5], [19, 51], [10.5, 54], [37, 55],
  [29, 61], [57, 62], [47, 63], [49.5, 68], [19, 69], [64, 71], [55, 74],
  [6.5, 75], [42, 76], [11, 81], [33, 86], [20, 97],
];
export const OFFICE_SEATS = SEATS.length;

interface Dest { x: number; y: number; pose: string; bubble: string; dur: [number, number]; seated?: boolean }
const DESTS: Dest[] = [
  { x: 87, y: 75, pose: "coffee", bubble: "咖啡时间", dur: [7000, 11000], seated: true },
  { x: 84, y: 59, pose: "standcoffee", bubble: "续杯中", dur: [5000, 8000] },
  { x: 77, y: 90, pose: "phone", bubble: "摸鱼中", dur: [7000, 10000], seated: true },
  { x: 63, y: 95, pose: "wave", bubble: "打印中", dur: [4000, 6000] },
  { x: 27, y: 51, pose: "stretch", bubble: "看看窗外", dur: [4500, 6500] },
];
const BATHROOM: Dest = { x: 93.5, y: 65, pose: "idle0", bubble: "去洗手间", dur: [4000, 6000] };
const POSES = ["walk0","walk1","walk2","walk3","walk4","walk5","walk6","walk7",
  "type0","type1","type2","coffee","phone","sleep","idle0","idle1","blink","stretch","wave","standcoffee"];
// 分层配饰：身体层之上叠一层配饰精灵，按账号 key 稳定分配，每人一个样。
// w=宽度占精灵宽比例，y=离地高度占精灵高比例，fx/px=正面/侧面横向偏移（侧面按朝向）
const ACCESSORIES: Array<{ name: string; w: number; y: number; fx: number; px: number } | null> = [
  { name: "headphones", w: 0.98, y: 0.87, fx: 0, px: 0.05 },
  { name: "glasses", w: 0.54, y: 0.80, fx: 0, px: 0.13 },
  { name: "bow", w: 0.52, y: 1.0, fx: 0.22, px: 0.02 },
  { name: "scarf", w: 0.64, y: 0.60, fx: 0, px: 0.04 },
  { name: "cap", w: 0.80, y: 0.95, fx: 0, px: 0.07 },
  { name: "star", w: 0.36, y: 0.93, fx: -0.24, px: -0.10 },
  { name: "bowtie", w: 0.44, y: 0.55, fx: 0, px: 0.13 },
  { name: "flower", w: 0.38, y: 0.94, fx: 0.26, px: 0.14 },
  null,
  null,
];
// 兜帽淡彩染色，与配饰组合出几十种长相
const HOOD_TINTS = [0xffffff, 0xffe3ec, 0xdfeaff, 0xe2f5e4, 0xefe4ff, 0xffe9d2, 0xdff5f2, 0xfff3c9];
const FRONT_POSES = new Set(["idle0", "idle1", "blink", "stretch", "wave", "standcoffee"]);
function hashKey(key: string, salt: number): number {
  let h = salt;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}
function spriteWidthPct(y: number): number { return y < 30 ? 3.4 : 2.9 + y * 0.044; }
function rand(min: number, max: number): number { return min + Math.random() * (max - min); }
function pick<T>(arr: T[]): T { return arr[Math.floor(Math.random() * arr.length)]; }

// ---------- 行为状态机 ----------
type Mode = "work" | "desk-idle" | "standup" | "walk" | "arrive" | "away";
interface AgentState {
  seat: number; x: number; y: number; vx: number; vy: number;
  pose: string; flip: boolean; bubble: string; bubbleSince: number;
  opacity: number; mode: Mode; until: number; phase: number; dist: number;
  path: Array<[number, number]>; onArrive: (() => void) | null;
  presence: OfficePresence; active: boolean; scaleY: number; shadow: number;
}
const states = new Map<string, AgentState>();
let currentAgents: OfficeAgentInput[] = [];

function route(st: AgentState, tx: number, ty: number): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const fromMezz = st.y < 30;
  const toMezz = ty < 30;
  if (fromMezz && !toMezz) pts.push([st.x, 27.5], [45, 27.5], [68, 63], [70, 88]);
  else if (!fromMezz && toMezz) pts.push([70, 88], [68, 63], [45, 27.5], [tx, 27.5]);
  else if (!fromMezz && Math.abs(tx - st.x) > 14) pts.push([st.x + 3.5, Math.min(90, st.y + 8)], [st.x + 3.5, 88], [tx, 88]);
  else if (fromMezz) pts.push([st.x, 27.5], [tx, 27.5]);
  else pts.push([st.x + 3.5, Math.min(90, st.y + 6)]);
  pts.push([tx, ty]);
  return pts;
}
function setBubble(st: AgentState, text: string): void {
  if (st.bubble !== text) { st.bubble = text; st.bubbleSince = performance.now(); }
}
function startWalk(st: AgentState, tx: number, ty: number, onArrive: () => void): void {
  st.path = route(st, tx, ty);
  st.onArrive = onArrive;
  st.mode = "walk";
  setBubble(st, "");
  st.opacity = 1;
}
function standUpThen(st: AgentState, now: number, go: () => void): void {
  st.mode = "standup"; st.pose = "idle1"; st.flip = false;
  setBubble(st, "");
  st.until = now + rand(320, 520);
  st.onArrive = go;
}
function goHome(st: AgentState): void {
  const [sx, sy] = SEATS[st.seat];
  st.opacity = 1;
  startWalk(st, sx, sy, () => {
    st.mode = "arrive"; st.pose = "idle0";
    st.until = performance.now() + rand(300, 500);
    st.onArrive = () => startWork(st, performance.now());
  });
}
function startWork(st: AgentState, now: number): void {
  const [sx, sy] = SEATS[st.seat];
  st.x = sx; st.y = sy; st.vx = 0; st.vy = 0;
  st.mode = "work"; st.flip = true; st.opacity = 1;
  st.pose = st.presence === "offline" ? "sleep" : "type0";
  setBubble(st, st.presence === "offline" ? "需重登" : Math.random() < 0.3 ? "···" : "");
  st.until = now + (st.active ? rand(24000, 40000) : rand(13000, 30000));
}
function scheduleNext(st: AgentState, now: number): void {
  if (st.presence === "offline") { startWork(st, now); return; }
  const limited = st.presence === "limited" || st.presence === "low";
  const roll = Math.random();
  if (roll < (limited ? 0.2 : 0.12)) {
    const dest = pick(DESTS);
    standUpThen(st, now, () => startWalk(st, dest.x + rand(-1.2, 1.2), dest.y, () => {
      st.mode = "away"; st.pose = dest.pose; st.flip = Boolean(dest.seated);
      setBubble(st, dest.bubble);
      st.until = performance.now() + rand(dest.dur[0], dest.dur[1]);
    }));
  } else if (roll < (limited ? 0.28 : 0.19)) {
    standUpThen(st, now, () => startWalk(st, BATHROOM.x, BATHROOM.y, () => {
      st.mode = "away"; st.pose = BATHROOM.pose; st.flip = false;
      setBubble(st, BATHROOM.bubble);
      st.opacity = 0;
      st.until = performance.now() + rand(BATHROOM.dur[0], BATHROOM.dur[1]);
    }));
  } else if (roll < (limited ? 0.55 : 0.4)) {
    st.mode = "desk-idle";
    st.pose = pick(["phone", "phone", "sleep", "coffee"]);
    st.flip = true;
    setBubble(st, st.pose === "phone" ? "摸鱼中" : st.pose === "sleep" ? "Zzz" : "咖啡时间");
    st.until = now + rand(5500, 9500);
  } else if (roll < 0.48) {
    st.mode = "desk-idle";
    st.pose = st.active ? "wave" : "stretch";
    st.flip = false;
    setBubble(st, st.active ? "在这儿" : "伸个懒腰");
    st.until = now + rand(2800, 4400);
  } else startWork(st, now);
}

function tickAgent(st: AgentState, now: number, dt: number): void {
  st.scaleY = 1; st.shadow = 1;
  if (st.mode === "walk") {
    const target = st.path[0];
    if (!target) {
      st.vx = 0; st.vy = 0;
      const cb = st.onArrive; st.onArrive = null; cb?.();
      return;
    }
    const dx = target[0] - st.x;
    const dy = (target[1] - st.y) * 0.48;
    const dist = Math.hypot(dx, dy);
    const isLast = st.path.length === 1;
    if (dist < (isLast ? 0.35 : 1.6)) {
      st.path.shift();
      if (!st.path.length) {
        st.x = target[0]; st.y = target[1]; st.vx = 0; st.vy = 0;
        const cb = st.onArrive; st.onArrive = null; cb?.();
      }
      return;
    }
    const maxSpeed = st.y < 30 ? 4.6 : 5.6;
    const desired = isLast ? Math.min(maxSpeed, 1.2 + dist * 1.1) : maxSpeed;
    const accel = 9;
    st.vx += Math.max(-accel * dt, Math.min(accel * dt, (dx / dist) * desired - st.vx));
    st.vy += Math.max(-accel * dt, Math.min(accel * dt, (dy / dist) * desired - st.vy));
    for (const other of states.values()) {
      if (other === st) continue;
      const ox = st.x - other.x;
      const oy = (st.y - other.y) * 0.48;
      const od = Math.hypot(ox, oy);
      if (od > 0.01 && od < 2.6) {
        st.vx += (ox / od) * (2.6 - od) * 1.4 * dt;
        st.vy += (oy / od) * (2.6 - od) * 1.4 * dt;
      }
    }
    const mx = st.vx * dt;
    st.x += mx;
    st.y += (st.vy / 0.48) * dt;
    st.dist += Math.hypot(mx, st.vy * dt);
    if (Math.abs(st.vx) > 0.4) st.flip = st.vx < 0;
    const frame = Math.floor(st.dist / 0.42) % 8;
    st.pose = `walk${frame}`;
    if (frame === 1 || frame === 5) { st.scaleY = 0.965; st.shadow = 1.12; }
    else if (frame === 3 || frame === 7) { st.scaleY = 1.025; st.shadow = 0.82; }
    return;
  }
  if (now >= st.until) {
    if (st.mode === "away") { st.opacity = 1; goHome(st); }
    else if (st.mode === "standup" || st.mode === "arrive") {
      const cb = st.onArrive; st.onArrive = null;
      if (cb) cb(); else startWork(st, now);
    } else scheduleNext(st, now);
    return;
  }
  const t = now / 1000 + st.phase;
  if (st.mode === "work" && st.presence !== "offline") {
    st.pose = ["type0", "type1", "type2", "type1"][Math.floor(t * 4.6) % 4];
    st.scaleY = 1 + Math.sin(t * 2.1) * 0.007;
  } else if (st.pose === "sleep") {
    st.scaleY = 1 + Math.sin(t * 1.15) * 0.012;
  } else if (st.mode === "away" || st.mode === "desk-idle") {
    st.scaleY = 1 + Math.sin(t * 1.7) * 0.009;
    if (st.pose === "idle0" && Math.sin(t * 0.9) > 0.985) st.pose = "blink";
    else if (st.pose === "blink" && Math.sin(t * 0.9) <= 0.985) st.pose = "idle0";
  }
  st.shadow = 2 - st.scaleY;
}

function ensureState(agent: OfficeAgentInput, seat: number, now: number): AgentState {
  let st = states.get(agent.key);
  if (!st) {
    st = {
      seat, x: SEATS[seat][0], y: SEATS[seat][1], vx: 0, vy: 0,
      pose: agent.presence === "offline" ? "sleep" : "type0",
      flip: true, bubble: agent.presence === "offline" ? "需重登" : "", bubbleSince: now,
      opacity: 1, mode: "work", until: now + rand(5000, 26000),
      phase: Math.random() * 20, dist: Math.random() * 10,
      path: [], onArrive: null,
      presence: agent.presence, active: agent.active, scaleY: 1, shadow: 1,
    };
    states.set(agent.key, st);
  }
  if (st.seat !== seat && st.mode !== "walk" && st.mode !== "away") {
    st.seat = seat;
    startWork(st, now);
  }
  st.presence = agent.presence;
  st.active = agent.active;
  return st;
}

// ---------- DOM 外壳（Pixi 画布挂载点 + 隐藏点击热区） ----------
export function renderOfficeHtml(
  agents: OfficeAgentInput[],
  page: number,
  pageCount: number,
  total: number,
  onlineCount: number,
): string {
  currentAgents = agents;
  const now = performance.now();
  agents.forEach((agent, i) => ensureState(agent, i, now));
  const hotspots = agents.map((agent) => `
    <button class="office-hotspot" data-office-key="${esc(agent.key)}"
      data-provider-id="${esc(agent.providerId)}" data-switch-uuid="${esc(agent.uuid)}"
      type="button" tabindex="-1" aria-hidden="true"></button>`).join("");
  return `
  <section class="office-wrap">
    <div class="office-head">
      <div class="office-title">办公室 <span>${total} 位员工 · ${onlineCount} 位在线</span></div>
      <div class="office-head-right">
        <span class="office-hint">点任意一位 Muse，进入他的聊天</span>
        ${pageCount > 1 ? `
          <button class="office-page-btn" data-office-page="-1" type="button" ${page <= 0 ? "disabled" : ""}>‹ 上一间</button>
          <span class="office-page-info">${page + 1} / ${pageCount}</span>
          <button class="office-page-btn" data-office-page="1" type="button" ${page >= pageCount - 1 ? "disabled" : ""}>下一间 ›</button>` : ""}
      </div>
    </div>
    <div class="office-scene">
      <div class="office-canvas"></div>
      ${agents.length ? "" : `<div class="office-empty">还没有员工入驻，先添加一个账号吧</div>`}
      ${hotspots}
    </div>
  </section>`;
}

// ---------- Pixi 场景 ----------
interface AgentNode {
  root: Container;
  sprite: Sprite;
  acc: Sprite;
  accDef: (typeof ACCESSORIES)[number];
  tint: number;
  shadow: Graphics;
  plate: Container;
  plateBg: Graphics;
  bubble: Container;
  bubbleBg: Graphics;
  bubbleText: Text;
  signature: string;
  hover: boolean;
}
let app: Application | null = null;
let mountedEl: HTMLElement | null = null;
let mounting = false;
let world: Container | null = null;
let bgLayer: Container | null = null;
let agentLayer: Container | null = null;
let dustLayer: Container | null = null;
const nodes = new Map<string, AgentNode>();
const textures = new Map<string, Texture>();
let parallax = { x: 0, y: 0, tx: 0, ty: 0 };
const dust: Array<{ g: Graphics; vx: number; vy: number; r: number }> = [];

const FONT = '"PingFang SC","Microsoft YaHei","Segoe UI",system-ui,sans-serif';
function makeText(text: string, size: number, fill: string, weight = "600"): Text {
  return new Text({
    text,
    style: new TextStyle({ fontFamily: FONT, fontSize: size, fontWeight: weight as never, fill }),
    resolution: 2,
  });
}

function buildPlate(agent: OfficeAgentInput, node: AgentNode): void {
  node.plate.removeChildren();
  const name = makeText(agent.name, 25, "#fff8ef", "700");
  const prov = makeText(agent.providerName, 20, "#e8dccb");
  prov.alpha = 0.75;
  const padX = 16;
  const dotR = 6;
  let w = padX * 2 + dotR * 2 + 8 + name.width + 8 + prov.width;
  if (agent.unread > 0) w += 34;
  const h = 40;
  const bg = new Graphics();
  const fill = node.hover || agent.active ? 0xc45c3a : 0x2b2620;
  bg.roundRect(-w / 2, -h / 2, w, h, h / 2).fill({ color: fill, alpha: node.hover || agent.active ? 0.95 : 0.72 });
  node.plateBg = bg;
  node.plate.addChild(bg);
  const dotColor = agent.presence === "online" ? 0x4cc38a
    : agent.presence === "low" || agent.presence === "limited" ? 0xf0a13c : 0xb0a89c;
  const dot = new Graphics().circle(0, 0, dotR).fill(dotColor);
  let cx = -w / 2 + padX + dotR;
  dot.position.set(cx, 0);
  node.plate.addChild(dot);
  cx += dotR + 8;
  name.position.set(cx, -name.height / 2);
  node.plate.addChild(name);
  cx += name.width + 8;
  prov.position.set(cx, -prov.height / 2);
  node.plate.addChild(prov);
  if (agent.unread > 0) {
    const badge = new Graphics().circle(0, 0, 15).fill(0xe0524d);
    badge.position.set(w / 2 - 4, -h / 2 + 2);
    const bt = makeText(agent.unread > 99 ? "99+" : String(agent.unread), 19, "#ffffff", "700");
    bt.anchor.set(0.5);
    bt.position.copyFrom(badge.position);
    node.plate.addChild(badge, bt);
  }
}

function buildBubble(node: AgentNode, text: string): void {
  node.bubble.removeChildren();
  if (!text) { node.bubble.visible = false; return; }
  const t = makeText(text, 23, "#6b5844", "700");
  const w = t.width + 28;
  const h = 38;
  const bg = new Graphics()
    .roundRect(-w / 2, -h / 2, w, h, 14)
    .fill({ color: 0xfffdf8, alpha: 0.95 });
  t.anchor.set(0.5);
  node.bubble.addChild(bg, t);
  node.bubble.visible = true;
}

function createNode(agent: OfficeAgentInput): AgentNode {
  const root = new Container();
  const shadow = new Graphics()
    .ellipse(0, 0, 52, 11)
    .fill({ color: 0x3a3024, alpha: 0.3 });
  const sprite = new Sprite(textures.get("type0"));
  sprite.anchor.set(0.5, 0.985);
  const accDef = ACCESSORIES[hashKey(agent.key, 7) % ACCESSORIES.length];
  const acc = new Sprite(accDef ? textures.get(`acc-${accDef.name}`) : Texture.EMPTY);
  acc.anchor.set(0.5);
  acc.visible = Boolean(accDef);
  const plate = new Container();
  const bubble = new Container();
  root.addChild(shadow, sprite, acc, plate, bubble);
  root.eventMode = "static";
  root.cursor = "pointer";
  root.hitArea = { contains: (x: number, y: number) => x > -70 && x < 70 && y > -260 && y < 10 } as never;
  const node: AgentNode = {
    root, sprite, acc, accDef,
    tint: HOOD_TINTS[hashKey(agent.key, 131) % HOOD_TINTS.length],
    shadow, plate, plateBg: new Graphics(),
    bubble, bubbleBg: new Graphics(), bubbleText: makeText("", 23, "#6b5844"),
    signature: "", hover: false,
  };
  root.on("pointertap", () => {
    document.querySelector<HTMLButtonElement>(
      `.office-hotspot[data-office-key="${CSS.escape(agent.key)}"]`,
    )?.click();
  });
  root.on("pointerover", () => { node.hover = true; node.signature = ""; });
  root.on("pointerout", () => { node.hover = false; node.signature = ""; });
  buildPlate(agent, node);
  agentLayer?.addChild(root);
  return node;
}

function syncNodes(): void {
  if (!agentLayer) return;
  const seen = new Set<string>();
  for (const agent of currentAgents) {
    seen.add(agent.key);
    let node = nodes.get(agent.key);
    if (!node) {
      node = createNode(agent);
      nodes.set(agent.key, node);
    }
    const sig = `${agent.name}|${agent.providerName}|${agent.presence}|${agent.unread}|${agent.active}|${node.hover}`;
    if (sig !== node.signature) {
      node.signature = sig;
      buildPlate(agent, node);
    }
  }
  for (const [key, node] of nodes) {
    if (!seen.has(key)) {
      node.root.destroy({ children: true });
      nodes.delete(key);
    }
  }
}

async function mount(el: HTMLElement): Promise<void> {
  if (mounting) return;
  mounting = true;
  try {
    const accNames = ACCESSORIES.filter(Boolean).map((a) => `acc-${a!.name}`);
    const allSprites = [...POSES, ...accNames];
    const [bgTex, ...poseTex] = await Promise.all([
      Assets.load<Texture>("/office/office-bg.webp"),
      ...allSprites.map((p) => Assets.load<Texture>(`/office/sprites/${p}.webp`)),
    ]);
    allSprites.forEach((p, i) => textures.set(p, poseTex[i]));

    app = new Application();
    await app.init({
      resizeTo: el,
      backgroundAlpha: 0,
      antialias: true,
      resolution: Math.min(2, window.devicePixelRatio || 1),
      autoDensity: true,
    });
    el.appendChild(app.canvas);
    mountedEl = el;

    world = new Container();
    bgLayer = new Container();
    agentLayer = new Container();
    agentLayer.sortableChildren = true;
    dustLayer = new Container();
    const bg = new Sprite(bgTex);
    bg.width = WORLD_W;
    bg.height = WORLD_H;
    bgLayer.addChild(bg);
    world.addChild(bgLayer, agentLayer, dustLayer);
    app.stage.addChild(world);

    // 阳光尘埃粒子
    dust.length = 0;
    for (let i = 0; i < 55; i++) {
      const g = new Graphics().circle(0, 0, rand(1.2, 3.2)).fill({ color: 0xfff3d6, alpha: rand(0.15, 0.5) });
      g.position.set(rand(0, WORLD_W * 0.72), rand(0, WORLD_H * 0.8));
      dustLayer.addChild(g);
      dust.push({ g, vx: rand(2, 7), vy: rand(-3.5, -1), r: rand(0, Math.PI * 2) });
    }

    app.canvas.addEventListener("pointermove", (ev) => {
      const rect = app!.canvas.getBoundingClientRect();
      parallax.tx = ((ev.clientX - rect.left) / rect.width - 0.5) * -14;
      parallax.ty = ((ev.clientY - rect.top) / rect.height - 0.5) * -8;
    });
    app.canvas.addEventListener("pointerleave", () => { parallax.tx = 0; parallax.ty = 0; });

    syncNodes();
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    app.ticker.add((ticker) => {
      if (!app || !world || !mountedEl) return;
      if (!mountedEl.isConnected) {
        // 视图已切走：保留 app 待下次挂载复用，仅暂停
        return;
      }
      const dt = Math.min(0.05, ticker.deltaMS / 1000);
      const now = performance.now();
      const scale = app.screen.width / WORLD_W;
      world.scale.set(scale);
      parallax.x += (parallax.tx - parallax.x) * Math.min(1, dt * 3.5);
      parallax.y += (parallax.ty - parallax.y) * Math.min(1, dt * 3.5);
      if (bgLayer) bgLayer.position.set(parallax.x, parallax.y);
      if (agentLayer) agentLayer.position.set(parallax.x * 0.45, parallax.y * 0.45);
      if (dustLayer) dustLayer.position.set(parallax.x * 0.7, parallax.y * 0.7);

      for (const p of dust) {
        p.r += dt * 0.7;
        p.g.x += (p.vx + Math.sin(p.r) * 3) * dt;
        p.g.y += p.vy * dt;
        if (p.g.y < -10) { p.g.y = WORLD_H * 0.82; p.g.x = rand(0, WORLD_W * 0.72); }
        if (p.g.x > WORLD_W * 0.78) p.g.x = -10;
      }

      for (const agent of currentAgents) {
        const st = states.get(agent.key);
        const node = nodes.get(agent.key);
        if (!st || !node) continue;
        if (!reduced) tickAgent(st, now, dt);
        const px = (st.x / 100) * WORLD_W;
        const py = (st.y / 100) * WORLD_H;
        const wPx = (spriteWidthPct(st.y) / 100) * WORLD_W;
        const baseScale = wPx / 300;
        const hoverBoost = node.hover ? 1.05 : 1;
        node.root.position.set(px, py);
        node.root.zIndex = Math.round(st.y * 10);
        node.root.alpha = st.opacity;
        node.sprite.texture = textures.get(st.pose) ?? node.sprite.texture;
        node.sprite.scale.set(
          baseScale * (st.flip ? -1 : 1) * hoverBoost,
          baseScale * st.scaleY * hoverBoost,
        );
        node.sprite.tint = agent.presence === "offline" ? 0xb8b2a6 : node.tint;
        if (node.accDef) {
          const front = FRONT_POSES.has(st.pose);
          const facing = st.flip ? -1 : 1;
          const accW = wPx * node.accDef.w * hoverBoost;
          const tex = node.acc.texture;
          node.acc.scale.set(
            (accW / tex.width) * (st.flip && !front ? -1 : 1),
            (accW / tex.width) * st.scaleY,
          );
          node.acc.position.set(
            (front ? node.accDef.fx : node.accDef.px * facing) * wPx,
            -400 * baseScale * st.scaleY * node.accDef.y,
          );
          node.acc.alpha = agent.presence === "offline" ? 0.55 : 1;
        }
        node.shadow.scale.set((wPx / 145) * st.shadow, st.shadow);
        node.shadow.alpha = 0.85 * st.shadow;
        const spriteH = 400 * baseScale * st.scaleY;
        node.plate.position.set(0, -spriteH - 16);
        const bubbleText = st.bubble;
        if ((node.bubbleText.text ?? "") !== bubbleText) {
          node.bubbleText.text = bubbleText;
          buildBubble(node, bubbleText);
        }
        node.bubble.position.set(0, -spriteH - 66);
        const age = Math.min(1, (now - st.bubbleSince) / 220);
        const pop = 0.7 + 0.3 * (1 - Math.pow(1 - age, 3));
        node.bubble.scale.set(pop);
      }
    });
  } finally {
    mounting = false;
  }
}

export function startOfficeAnimations(): void {
  const el = document.querySelector<HTMLElement>(".office-canvas");
  if (!el) return;
  if (app && mountedEl !== el) {
    // 视图重渲染后把已有画布搬进新容器，避免重新初始化闪烁
    el.appendChild(app.canvas);
    mountedEl = el;
    app.resizeTo = el;
    app.resize();
    syncNodes();
    return;
  }
  if (!app) void mount(el);
  else syncNodes();
}
