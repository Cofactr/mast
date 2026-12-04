import { useEffect, useRef, useState } from "react";
import { Icon } from "../../ui";

const PHRASES = ["status? and what is waiting on me", "show the disk and the release deck"];
/** Simulated dictation: words arrive over time, a live dot-matrix waveform ("B" variant: a bar field of dots plus a bright baseline). */
export function VoiceComposer({ onStop }: { onStop: (text: string) => void }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const [words, setWords] = useState(0);
  const [secs, setSecs] = useState(0);
  const text = PHRASES[0].split(" ");
  useEffect(() => {
    const t = setInterval(() => setWords((n) => Math.min(text.length, n + 1)), 420);
    const s = setInterval(() => setSecs((n) => n + 1), 1000);
    return () => {
      clearInterval(t);
      clearInterval(s);
    };
  }, [text.length]);
  useEffect(() => {
    const c = cv.current!;
    const g = c.getContext("2d")!;
    let raf = 0;
    const dpr = window.devicePixelRatio || 1;
    c.width = 560 * dpr;
    c.height = 56 * dpr;
    g.scale(dpr, dpr);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const cols = 70,
      gap = 8;
    const draw = (t: number) => {
      g.clearRect(0, 0, 560, 56);
      for (let x = 0; x < cols; x++) {
        const amp = reduce
          ? 0.3
          : Math.max(0, Math.sin(x * 0.35 + t / 260) * Math.sin(x * 0.11 - t / 700)) *
            Math.exp(-Math.pow((x - 35) / 22, 2)) *
            (0.6 + 0.4 * Math.sin(t / 130 + x));
        const h = Math.round(amp * 6);
        for (let y = 0; y <= h; y++) {
          const a = y === 0 ? 0.95 : 0.25 + (1 - y / 7) * 0.5;
          g.fillStyle = `rgba(214,241,219,${a})`;
          g.beginPath();
          g.arc(4 + x * gap, 50 - y * 7, y === 0 ? 2.3 : 1.7, 0, 7);
          g.fill();
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="cx-voice" data-testid="voice-composer" role="group" aria-label="Voice dictation">
      <div className="cx-vt">
        <span data-testid="voice-text">{text.slice(0, words).join(" ")}</span>
        <i className="cx-vg">{words < text.length ? " ▒▒░" : ""}</i>
      </div>
      <span className="cx-vtime">
        <i />
        0:{String(secs).padStart(2, "0")}
      </span>
      <canvas ref={cv} style={{ width: 560, height: 56 }} aria-hidden="true" />
      <button
        className="cx-vstop"
        data-testid="voice-stop"
        aria-label="Stop dictation"
        onClick={() => onStop(text.slice(0, Math.max(1, words)).join(" "))}
      >
        <Icon n="stop" />
      </button>
    </div>
  );
}
