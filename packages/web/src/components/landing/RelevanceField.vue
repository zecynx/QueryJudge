<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

/**
 * Decorative relevance matrix: one square per candidate judgement, colored by
 * its grade. A diagonal wave reveals the cells from the top-left to the
 * bottom-right, then keeps them floating. Canvas only; reduced motion paints
 * one still frame.
 */
const REVEAL_MS = 1_800;
const REVEAL_CELL_MS = 700;
const FLOAT_MS = 3_600;
const FRAME_MS = 1_000 / 30;
const CELL_DESKTOP = 64;
const GAP_DESKTOP = 16;
const CELL_MOBILE = 48;
const GAP_MOBILE = 12;
const COPY_MASK = 0.32;
const COPY_MASK_FADE = 32;

type Rgb = readonly [number, number, number];
type Grade = 0 | 1 | 2 | 3;

interface Palette {
  grades: readonly [Rgb, Rgb, Rgb, Rgb];
  dark: boolean;
}

interface MatrixCell {
  col: number;
  row: number;
  x: number;
  y: number;
  grade: Grade;
  alpha: number;
  delay: number;
  phase: number;
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const host = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const motion = ref<"static" | "animated">("static");

let ctx: CanvasRenderingContext2D | null = null;
let width = 0;
let height = 0;
let dpr = 1;
let cellSize = CELL_DESKTOP;
let pitch = CELL_DESKTOP + GAP_DESKTOP;
let originX = 0;
let originY = 0;
let cols = 0;
let rows = 0;
let cells: MatrixCell[] = [];
let copyRect: Rect | null = null;
let palette: Palette = {
  grades: [
    [107, 114, 128],
    [194, 65, 12],
    [161, 98, 7],
    [21, 128, 61],
  ],
  dark: false,
};

let rafId: number | null = null;
let lastFrame = 0;
let lastDraw = 0;
let elapsed = 0;
let running = false;
let visible = true;
let reducedMotion = false;

let motionQuery: MediaQueryList | null = null;
let resizeObserver: ResizeObserver | null = null;
let intersectionObserver: IntersectionObserver | null = null;
let themeObserver: MutationObserver | null = null;

function parseColor(value: string, fallback: Rgb): Rgb {
  const input = value.trim();
  const full = /^#([0-9a-f]{6})$/i.exec(input);
  if (full) {
    const number = Number.parseInt(full[1], 16);
    return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
  }

  const short = /^#([0-9a-f]{3})$/i.exec(input);
  if (short) {
    const [r, g, b] = short[1];
    return [
      Number.parseInt(`${r}${r}`, 16),
      Number.parseInt(`${g}${g}`, 16),
      Number.parseInt(`${b}${b}`, 16),
    ];
  }

  const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(input);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }

  return fallback;
}

function readPalette(): Palette {
  const styles = host.value ? getComputedStyle(host.value) : null;
  const read = (name: string, fallback: Rgb): Rgb =>
    parseColor(styles?.getPropertyValue(name) ?? "", fallback);

  return {
    grades: [
      read("--grade-0", [107, 114, 128]),
      read("--grade-1", [194, 65, 12]),
      read("--grade-2", [161, 98, 7]),
      read("--grade-3", [21, 128, 61]),
    ],
    dark: document.documentElement.classList.contains("dark"),
  };
}

function rgba([red, green, blue]: Rgb, alpha: number): string {
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cellGeometry(): void {
  const mobile = width <= 640;
  cellSize = mobile ? CELL_MOBILE : CELL_DESKTOP;
  const gap = mobile ? GAP_MOBILE : GAP_DESKTOP;
  pitch = cellSize + gap;

  cols = Math.ceil(width / pitch) + 1;
  rows = Math.ceil(height / pitch) + 1;
  const matrixWidth = cols * pitch - gap;
  const matrixHeight = rows * pitch - gap;
  originX = (width - matrixWidth) / 2;
  originY = (height - matrixHeight) / 2;
}

const GRADE_ALPHA: readonly [number, number, number, number] = [0.24, 0.32, 0.3, 0.22];

function pickGrade(
  col: number,
  row: number,
  columnCount: number,
  rowCount: number,
  random: () => number,
): Grade {
  const x = columnCount > 1 ? col / (columnCount - 1) : 0;
  const y = rowCount > 1 ? row / (rowCount - 1) : 0;
  const roll = random();

  if (x > 0.55 && y > 0.68) {
    if (roll < 0.4) return 1;
    if (roll < 0.58) return 2;
    if (roll < 0.61) return 0;
    return 3;
  }

  if (roll < 0.03) return 0;
  if (roll < 0.12) return 1;
  if (roll < 0.32) return 2;
  return 3;
}

function baseAlpha(grade: Grade): number {
  return GRADE_ALPHA[grade];
}

function colorFor(grade: Grade): Rgb {
  return palette.grades[grade];
}

function createCells(): MatrixCell[] {
  cellGeometry();
  const random = seeded(Math.round(width * 31 + height * 17 + 11));
  const maxDiagonal = Math.max(1, cols + rows - 2);
  const list: MatrixCell[] = [];

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const grade = pickGrade(col, row, cols, rows, random);
      list.push({
        col,
        row,
        x: originX + col * pitch,
        y: originY + row * pitch,
        grade,
        alpha: clamp(baseAlpha(grade) + (random() - 0.5) * 0.04, 0.08, 0.6),
        delay: ((col + row) / maxDiagonal) * REVEAL_MS,
        phase: (col + row) * 0.22 + random() * 0.5,
      });
    }
  }

  return list;
}

function measureLayout(): void {
  const surface = host.value;
  if (!surface) return;

  const hero = surface.closest(".hero");
  const copy = hero?.querySelector<HTMLElement>(".hero-copy");
  const fieldRect = surface.getBoundingClientRect();

  const relative = (element: HTMLElement | null): Rect | null => {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      left: rect.left - fieldRect.left,
      top: rect.top - fieldRect.top,
      right: rect.right - fieldRect.left,
      bottom: rect.bottom - fieldRect.top,
    };
  };

  copyRect = relative(copy);
}

function copyMask(x: number, y: number): number {
  if (!copyRect) return 1;
  if (
    x >= copyRect.left &&
    x <= copyRect.right &&
    y >= copyRect.top &&
    y <= copyRect.bottom
  ) {
    return COPY_MASK;
  }

  const dx = Math.max(copyRect.left - x, 0, x - copyRect.right);
  const dy = Math.max(copyRect.top - y, 0, y - copyRect.bottom);
  const distance = Math.hypot(dx, dy);
  return COPY_MASK + (1 - COPY_MASK) * clamp(distance / COPY_MASK_FADE, 0, 1);
}

function drawCells(now: number, still: boolean): void {
  if (!ctx) return;

  const omega = (Math.PI * 2) / FLOAT_MS;
  const revealWindow = REVEAL_CELL_MS;
  const themeBoost = palette.dark ? 1.12 : 1;

  for (const cell of cells) {
    const reveal = still
      ? 1
      : clamp((now - cell.delay) / revealWindow, 0, 1);
    if (reveal <= 0) continue;

    const eased = 1 - (1 - reveal) ** 3;
    const wave = Math.sin(now * omega - (cell.col + cell.row) * 0.22);
    const float = Math.sin(now * omega - cell.phase);
    const highlight = still ? 0 : Math.max(0, (wave - 0.65) / 0.35);
    const lift = still ? 0 : float * 4 + highlight * 5;
    const scale = still
      ? 1
      : (0.74 + 0.26 * eased) * (1 + highlight * 0.07 + float * 0.015);
    const size = cellSize * scale;
    const alpha = still
      ? cell.alpha * themeBoost * copyMask(cell.x, cell.y)
      : Math.min(
          0.9,
          cell.alpha *
            themeBoost *
            (0.88 + 0.12 * (float * 0.5 + 0.5)) *
            (1 + highlight * 0.6) *
            eased *
            copyMask(cell.x, cell.y),
        );
    if (alpha <= 0.006) continue;

    const x = cell.x + (cellSize - size) / 2;
    const y = cell.y + (cellSize - size) / 2 - lift + (1 - eased) * 14;

    ctx.globalAlpha = alpha;
    ctx.fillStyle = rgba(colorFor(cell.grade), 1);
    ctx.fillRect(x, y, size, size);
  }

  ctx.globalAlpha = 1;
}

function draw(now: number, still: boolean): void {
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  drawCells(now, still);
}

function requestFrame(callback: FrameRequestCallback): number {
  if (typeof window.requestAnimationFrame === "function") {
    return window.requestAnimationFrame(callback);
  }
  return window.setTimeout(() => callback(performance.now()), 16);
}

function cancelFrame(id: number): void {
  if (typeof window.cancelAnimationFrame === "function") {
    window.cancelAnimationFrame(id);
  } else {
    window.clearTimeout(id);
  }
}

function frame(now: number): void {
  if (!running) return;

  const delta = lastFrame === 0 ? 16.667 : Math.min(now - lastFrame, 48);
  lastFrame = now;
  elapsed += delta;

  if (lastDraw === 0 || now - lastDraw >= FRAME_MS - 1) {
    lastDraw = now;
    draw(elapsed, false);
  }

  rafId = requestFrame(frame);
}

function start(): void {
  if (running || !ctx) return;
  running = true;
  lastFrame = 0;
  lastDraw = 0;
  rafId = requestFrame(frame);
}

function stop(): void {
  running = false;
  if (rafId !== null) {
    cancelFrame(rafId);
    rafId = null;
  }
  lastFrame = 0;
  lastDraw = 0;
}

function sync(): void {
  motion.value = reducedMotion || !ctx ? "static" : "animated";

  const canRun = !reducedMotion && !document.hidden && visible && ctx !== null;
  if (canRun) {
    start();
    return;
  }

  stop();
  if (reducedMotion) draw(0, true);
}

function resize(): void {
  const element = canvas.value;
  const surface = host.value;
  if (!element || !surface) return;

  const rect = surface.getBoundingClientRect();
  width = Math.max(1, Math.round(rect.width || window.innerWidth));
  height = Math.max(1, Math.round(rect.height || window.innerHeight));
  dpr = 1;
  element.width = Math.round(width * dpr);
  element.height = Math.round(height * dpr);

  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  palette = readPalette();
  measureLayout();
  cells = createCells();

  if (!running) draw(elapsed, reducedMotion);
}

function onMotionChange(event: MediaQueryListEvent): void {
  reducedMotion = event.matches;
  sync();
}

function onVisibilityChange(): void {
  sync();
}

onMounted(() => {
  const element = canvas.value;
  if (!element) return;

  ctx = element.getContext("2d");
  if (!ctx) {
    motion.value = "static";
    return;
  }

  motionQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  reducedMotion = motionQuery?.matches ?? false;
  motion.value = reducedMotion ? "static" : "animated";

  resize();

  if (typeof ResizeObserver === "function" && host.value) {
    resizeObserver = new ResizeObserver(() => resize());
    resizeObserver.observe(host.value);
  } else {
    window.addEventListener("resize", resize);
  }

  if (typeof IntersectionObserver === "function" && host.value) {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true;
        sync();
      },
      { rootMargin: "120px" },
    );
    intersectionObserver.observe(host.value);
  }

  if (typeof MutationObserver === "function") {
    themeObserver = new MutationObserver(() => {
      palette = readPalette();
      if (!running) draw(elapsed, reducedMotion);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
  }

  motionQuery?.addEventListener?.("change", onMotionChange);
  document.addEventListener("visibilitychange", onVisibilityChange);
  sync();
});

onBeforeUnmount(() => {
  stop();
  motionQuery?.removeEventListener?.("change", onMotionChange);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  resizeObserver?.disconnect();
  intersectionObserver?.disconnect();
  themeObserver?.disconnect();
  window.removeEventListener("resize", resize);
  ctx = null;
});
</script>

<template>
  <div
    ref="host"
    class="relevance-field"
    data-mode="matrix"
    aria-hidden="true"
    :data-motion="motion"
  >
    <canvas ref="canvas" class="rf-canvas" />
  </div>
</template>

<style scoped>
.relevance-field {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.rf-canvas {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}
</style>
