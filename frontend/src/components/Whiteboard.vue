<template>
  <div class="whiteboard-wrapper">
    <!-- Toolbar -->
    <div class="toolbar">
      <label>颜色
        <input type="color" v-model="color" />
      </label>
      <label>粗细
        <input type="range" min="1" max="20" v-model.number="lineWidth" />
        <span>{{ lineWidth }}</span>
      </label>
      <button @click="clearBoard">清空</button>
      <span class="room-label">房间：{{ roomId }}</span>
      <span class="status" :class="wsStatus">{{ statusText }}</span>
    </div>

    <!-- Canvas -->
    <canvas
      ref="canvasRef"
      @mousedown="onMouseDown"
      @mousemove="onMouseMove"
      @mouseup="onMouseUp"
      @mouseleave="onMouseUp"
      @touchstart.prevent="onTouchStart"
      @touchmove.prevent="onTouchMove"
      @touchend.prevent="onMouseUp"
    />
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, computed } from 'vue';

// ── Room ID from URL hash, e.g. /#room-abc  or  /?room=abc ──────────────────
function getRoomId() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('room')) return params.get('room');
  const hash = window.location.hash.replace('#', '');
  return hash || 'default';
}

const roomId = ref(getRoomId());
const color = ref('#e2e2e2');
const lineWidth = ref(3);
const canvasRef = ref(null);
const wsStatus = ref('connecting'); // 'connecting' | 'open' | 'closed'

const statusText = computed(() => ({
  connecting: '连接中…',
  open: '已连接',
  closed: '已断开',
}[wsStatus.value]));

// ── Drawing state ────────────────────────────────────────────────────────────
let ctx = null;
let isDrawing = false;
let currentStroke = null; // { id, color, width, points: [{x,y}] }

function getPos(e) {
  const rect = canvasRef.value.getBoundingClientRect();
  const src = e.touches ? e.touches[0] : e;
  return {
    x: (src.clientX - rect.left) * (canvasRef.value.width / rect.width),
    y: (src.clientY - rect.top) * (canvasRef.value.height / rect.height),
  };
}

function resizeCanvas() {
  const canvas = canvasRef.value;
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight - 48; // minus toolbar
  redrawAll();
}

// ── Stroke storage (all completed strokes) ───────────────────────────────────
const strokes = [];
// In-progress remote strokes keyed by id
const remoteActive = {};

function redrawAll() {
  if (!ctx) return;
  ctx.clearRect(0, 0, canvasRef.value.width, canvasRef.value.height);
  for (const stroke of strokes) drawStroke(stroke);
}

function drawStroke(stroke) {
  if (!stroke.points || stroke.points.length < 2) return;
  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = stroke.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
  for (let i = 1; i < stroke.points.length; i++) {
    ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawSegment(from, to, strokeColor, width) {
  ctx.save();
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  ctx.restore();
}

// ── Local drawing handlers ───────────────────────────────────────────────────
function onMouseDown(e) {
  isDrawing = true;
  const pos = getPos(e);
  currentStroke = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    color: color.value,
    width: lineWidth.value,
    points: [pos],
  };
  send({ type: 'stroke-start', stroke: { ...currentStroke } });
}

function onMouseMove(e) {
  if (!isDrawing || !currentStroke) return;
  const pos = getPos(e);
  const prev = currentStroke.points[currentStroke.points.length - 1];
  currentStroke.points.push(pos);
  // Draw locally
  drawSegment(prev, pos, currentStroke.color, currentStroke.width);
  send({ type: 'stroke-move', id: currentStroke.id, from: prev, to: pos,
         color: currentStroke.color, width: currentStroke.width });
}

function onMouseUp() {
  if (!isDrawing || !currentStroke) return;
  isDrawing = false;
  strokes.push({ ...currentStroke });
  send({ type: 'stroke-end', stroke: { ...currentStroke } });
  currentStroke = null;
}

function onTouchStart(e) { onMouseDown(e); }
function onTouchMove(e) { onMouseMove(e); }

function clearBoard() {
  strokes.length = 0;
  ctx.clearRect(0, 0, canvasRef.value.width, canvasRef.value.height);
  send({ type: 'clear' });
}

// ── WebSocket ────────────────────────────────────────────────────────────────
let ws = null;
let reconnectTimer = null;

function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const host = location.host; // handled by Vite proxy in dev
  return `${proto}://${host}/ws?room=${roomId.value}`;
}

function connect() {
  wsStatus.value = 'connecting';
  ws = new WebSocket(wsUrl());

  ws.onopen = () => { wsStatus.value = 'open'; };

  ws.onmessage = ({ data }) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    handleMessage(msg);
  };

  ws.onclose = () => {
    wsStatus.value = 'closed';
    // Auto-reconnect after 3 s
    reconnectTimer = setTimeout(connect, 3000);
  };

  ws.onerror = () => ws.close();
}

function send(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'init':
      // Server sends full history on join
      strokes.length = 0;
      for (const s of msg.strokes) strokes.push(s);
      redrawAll();
      break;

    case 'stroke-start':
      remoteActive[msg.stroke.id] = { ...msg.stroke, points: [...msg.stroke.points] };
      break;

    case 'stroke-move': {
      const s = remoteActive[msg.id];
      if (s) {
        s.points.push(msg.to);
        drawSegment(msg.from, msg.to, msg.color, msg.width);
      }
      break;
    }

    case 'stroke-end':
      if (msg.stroke) {
        strokes.push(msg.stroke);
        delete remoteActive[msg.stroke.id];
      }
      break;

    case 'clear':
      strokes.length = 0;
      ctx.clearRect(0, 0, canvasRef.value.width, canvasRef.value.height);
      break;
  }
}

// ── Lifecycle ────────────────────────────────────────────────────────────────
onMounted(() => {
  ctx = canvasRef.value.getContext('2d');
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);
  connect();
});

onUnmounted(() => {
  window.removeEventListener('resize', resizeCanvas);
  clearTimeout(reconnectTimer);
  if (ws) ws.close();
});
</script>

<style scoped>
.whiteboard-wrapper {
  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100vw;
}

.toolbar {
  height: 48px;
  background: #16213e;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 0 16px;
  color: #ccc;
  font-size: 14px;
  flex-shrink: 0;
  border-bottom: 1px solid #0f3460;
  user-select: none;
}

.toolbar label {
  display: flex;
  align-items: center;
  gap: 6px;
}

.toolbar input[type="color"] {
  width: 32px;
  height: 28px;
  border: none;
  background: none;
  cursor: pointer;
  padding: 0;
}

.toolbar button {
  padding: 4px 12px;
  background: #e94560;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
}

.toolbar button:hover { background: #c73652; }

.room-label {
  margin-left: auto;
  color: #888;
}

.status {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 10px;
}
.status.open       { background: #1a5c38; color: #4ade80; }
.status.connecting { background: #4a3a00; color: #facc15; }
.status.closed     { background: #4a0000; color: #f87171; }

canvas {
  flex: 1;
  display: block;
  cursor: crosshair;
  touch-action: none;
}
</style>
