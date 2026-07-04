import { useEffect, useRef, useState } from 'react';
import type { BaseItem, SketchData } from '../types';
import { api } from '../api';
import { PenIcon, EraserIcon, TrashIcon } from './icons';

interface Props {
  item: BaseItem;
  onUpdate: (patch: Partial<BaseItem>) => void;
  onClose: () => void;
}

type Tool = 'pencil' | 'eraser';
type SizeKey = 'sm' | 'md' | 'lg';
const SIZE_PX: Record<SizeKey, number> = { sm: 3, md: 6, lg: 12 };
const COLORS = ['#1a1510', '#D97435', '#E8B830', '#2a9d8f', '#e76f51', '#8b5cf6'];

interface StrokeRec { color: string; size: number; points: [number, number][]; }

// Sketch items hold a rasterised PNG. The editor is a fullscreen blank
// "paper" — a plain <canvas> with pencil/eraser tools. Everything is
// re-rendered from a stroke list on undo/clear so the eraser can simply
// paint white rather than needing real alpha erasure.
export default function SketchEditor({ item, onUpdate, onClose }: Props) {
  const data = item.data as Partial<SketchData>;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const baseImgRef = useRef<HTMLImageElement | null>(null);
  const strokesRef = useRef<StrokeRec[]>([]);
  const drawingRef = useRef<StrokeRec | null>(null);

  const [tool, setTool] = useState<Tool>('pencil');
  const [color, setColor] = useState('#1a1510');
  const [size, setSize] = useState<SizeKey>('md');
  const [historyTick, setHistoryTick] = useState(0);
  const [saving, setSaving] = useState(false);

  const W = 900;
  const ratio = (item.h || 148) / (item.w || 198);
  const H = Math.max(480, Math.min(680, Math.round(W * ratio)));

  function redraw() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (baseImgRef.current) ctx.drawImage(baseImgRef.current, 0, 0, canvas.width, canvas.height);
    for (const s of strokesRef.current) drawStroke(ctx, s);
  }

  function drawStroke(ctx: CanvasRenderingContext2D, s: StrokeRec) {
    if (!s.points.length) return;
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    const [x0, y0] = s.points[0];
    ctx.moveTo(x0, y0);
    for (let i = 1; i < s.points.length; i++) ctx.lineTo(s.points[i][0], s.points[i][1]);
    if (s.points.length === 1) ctx.lineTo(x0 + 0.01, y0 + 0.01);
    ctx.stroke();
    ctx.restore();
  }

  // Load any existing drawing once, so reopening a sketch lets you keep drawing on it.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = W;
    canvas.height = H;
    if (data.url) {
      const img = new Image();
      img.onload = () => { baseImgRef.current = img; redraw(); };
      img.src = data.url;
    } else {
      redraw();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toLocal(e: React.PointerEvent): [number, number] {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return [
      (e.clientX - rect.left) * (canvas.width / rect.width),
      (e.clientY - rect.top) * (canvas.height / rect.height),
    ];
  }

  function onPointerDown(e: React.PointerEvent) {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const [x, y] = toLocal(e);
    drawingRef.current = {
      color: tool === 'eraser' ? '#ffffff' : color,
      size: SIZE_PX[size],
      points: [[x, y]],
    };
  }
  function onPointerMove(e: React.PointerEvent) {
    const s = drawingRef.current;
    if (!s) return;
    const [x, y] = toLocal(e);
    const [px, py] = s.points[s.points.length - 1];
    s.points.push([x, y]);
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.restore();
  }
  function onPointerUp() {
    const s = drawingRef.current;
    if (s) strokesRef.current.push(s);
    drawingRef.current = null;
    setHistoryTick((n) => n + 1);
  }

  function undo() {
    if (!strokesRef.current.length) return;
    strokesRef.current.pop();
    redraw();
    setHistoryTick((n) => n + 1);
  }
  function clearAll() {
    strokesRef.current = [];
    baseImgRef.current = null;
    redraw();
    setHistoryTick((n) => n + 1);
  }

  async function handleClose() {
    const canvas = canvasRef.current;
    if (!canvas) { onClose(); return; }
    setSaving(true);
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob) {
        const { url } = await api.uploadImage(blob);
        onUpdate({ data: { ...data, url } });
      }
      onClose();
    } catch (err) {
      alert(`Failed to save drawing: ${(err as Error).message}`);
      setSaving(false);
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopPropagation(); void handleClose(); }
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Recomputed each render via historyTick so Undo disables once the stroke list empties.
  void historyTick;
  const hasStrokes = strokesRef.current.length > 0;

  return (
    <div
      className="fixed inset-0 z-[300000] flex items-center justify-center"
      style={{ background: 'rgba(15, 12, 8, 0.78)', backdropFilter: 'blur(6px)' }}
      onPointerDown={(e) => { if (e.target === e.currentTarget) void handleClose(); }}
    >
      <div
        className="flex flex-col"
        style={{ width: W, maxWidth: '94vw' }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Toolbar */}
        <div className="flex items-center gap-2 px-3 py-2 rounded-t-xl bg-paper border border-ink/10 flex-wrap">
          <span className="text-ink/55 mr-1"><PenIcon size={14} /></span>

          <ToolBtn active={tool === 'pencil'} title="Pencil" onClick={() => setTool('pencil')}>
            <PenIcon size={14} />
          </ToolBtn>
          <ToolBtn active={tool === 'eraser'} title="Eraser" onClick={() => setTool('eraser')}>
            <EraserIcon size={14} />
          </ToolBtn>

          <Divider />

          <div className="flex items-center gap-1" style={{ opacity: tool === 'eraser' ? 0.35 : 1, pointerEvents: tool === 'eraser' ? 'none' : 'auto' }}>
            {COLORS.map((c) => (
              <button
                key={c}
                onClick={() => setColor(c)}
                title={c}
                className="rounded-full border-0 cursor-pointer flex-shrink-0 transition-all"
                style={{
                  width: 18, height: 18,
                  background: c,
                  boxShadow: color === c ? `0 0 0 2px white, 0 0 0 3.5px ${c}` : '0 1px 3px rgba(0,0,0,0.18)',
                  transform: color === c ? 'scale(1.15)' : 'scale(1)',
                }}
              />
            ))}
          </div>

          <Divider />

          <div className="flex items-center gap-1">
            {(['sm', 'md', 'lg'] as const).map((k) => (
              <button
                key={k}
                onClick={() => setSize(k)}
                title={k}
                className="rounded-full border-0 cursor-pointer flex-shrink-0 flex items-center justify-center transition-all"
                style={{
                  width: 22, height: 22,
                  background: size === k ? 'rgba(217,116,53,0.14)' : 'transparent',
                  boxShadow: size === k ? '0 0 0 1.5px rgba(217,116,53,0.4)' : 'none',
                }}
              >
                <span
                  className="rounded-full"
                  style={{ width: SIZE_PX[k] + 2, height: SIZE_PX[k] + 2, background: '#1a1510' }}
                />
              </button>
            ))}
          </div>

          <Divider />

          <button
            onClick={undo}
            disabled={!hasStrokes}
            title="Undo last stroke"
            className="px-2 py-1 rounded text-[11px] font-semibold text-ink/70 hover:bg-ink/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
          >Undo</button>
          <button
            onClick={clearAll}
            title="Clear paper"
            className="w-7 h-7 rounded text-ink/55 hover:bg-ink/10 hover:text-ink flex items-center justify-center"
          ><TrashIcon size={14} /></button>

          <div className="flex-1" />

          <button
            onClick={handleClose}
            disabled={saving}
            title="Close and save (Esc)"
            className="w-7 h-7 rounded-full text-ink/55 hover:bg-ink/10 hover:text-ink flex items-center justify-center font-bold disabled:opacity-40"
          >{saving ? '…' : '×'}</button>
        </div>

        {/* Paper surface */}
        <div className="rounded-b-xl overflow-hidden" style={{ boxShadow: '0 24px 60px rgba(0,0,0,0.4)', lineHeight: 0 }}>
          <canvas
            ref={canvasRef}
            style={{
              width: '100%', height: 'auto', display: 'block', background: '#fff',
              touchAction: 'none',
              cursor: tool === 'eraser' ? 'cell' : 'crosshair',
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          />
        </div>
      </div>
    </div>
  );
}

function ToolBtn({ active, title, onClick, children }: { active: boolean; title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className="w-7 h-7 rounded flex items-center justify-center transition-colors"
      style={{
        background: active ? 'rgba(217,116,53,0.14)' : 'transparent',
        color: active ? '#D97435' : 'rgba(26,21,16,0.55)',
        boxShadow: active ? '0 0 0 1.5px rgba(217,116,53,0.4)' : 'none',
      }}
    >{children}</button>
  );
}

function Divider() {
  return <span className="w-px h-5 bg-ink/12 mx-1" />;
}
