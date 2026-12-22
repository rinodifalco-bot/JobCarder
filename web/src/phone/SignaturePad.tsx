import { useEffect, useImperativeHandle, useRef, type PointerEvent, type Ref } from 'react';

export interface PadHandle { clear: () => void; png: () => Promise<Blob> }
type Point = [number, number];
const RATIO = 0.5; // height / width

/** Points are kept as fractions of the width, so turning the phone redraws the signature instead of losing it. */
export function SignaturePad({ ref, onEmpty }: { ref: Ref<PadHandle>; onEmpty: (empty: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Point[][]>([]);
  const pen = useRef<number | null>(null);

  const draw = (c: HTMLCanvasElement) => {
    const g = c.getContext('2d')!;
    const w = c.width;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, c.height);
    g.strokeStyle = g.fillStyle = '#0d0f11';
    g.lineWidth = w * 0.008;
    g.lineCap = g.lineJoin = 'round';
    for (const s of strokes.current) {
      g.beginPath();
      if (s.length === 1) { g.arc(s[0][0] * w, s[0][1] * w, w * 0.006, 0, 7); g.fill(); continue; }
      s.forEach(([x, y], i) => (i ? g.lineTo(x * w, y * w) : g.moveTo(x * w, y * w)));
      g.stroke();
    }
  };
  useEffect(() => {
    const c = canvas.current!;
    const fit = () => { c.width = Math.round(c.clientWidth * devicePixelRatio); c.height = Math.round(c.width * RATIO); draw(c); };
    fit();
    const o = new ResizeObserver(fit);
    o.observe(c);
    return () => o.disconnect();
  }, []);
  useImperativeHandle(ref, () => ({
    clear: () => { strokes.current = []; draw(canvas.current!); onEmpty(true); },
    png: () => {
      const c = document.createElement('canvas');
      c.width = 800;
      c.height = 800 * RATIO;
      draw(c);
      return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('No image'))), 'image/png'));
    },
  }));
  const at = (e: PointerEvent): Point => {
    const r = canvas.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.width];
  };
  return (
    <canvas ref={canvas} className="phPad" aria-label="Sign here with a finger"
      onPointerDown={(e) => { if (pen.current !== null) return; pen.current = e.pointerId; e.currentTarget.setPointerCapture(e.pointerId); strokes.current.push([at(e)]); draw(e.currentTarget); onEmpty(false); }}
      onPointerMove={(e) => { if (pen.current !== e.pointerId) return; strokes.current.at(-1)!.push(at(e)); draw(e.currentTarget); }}
      onPointerUp={() => { pen.current = null; }} onPointerCancel={() => { pen.current = null; }} />
  );
}
