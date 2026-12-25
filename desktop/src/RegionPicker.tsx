import { type PointerEvent, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { type Region, saveRegion, savedRegion } from "./regions";
import "./RegionPicker.css";

const SMALLEST = 24; // pixels each way; a smaller box was meant as a click

// `place` is where this window is on the monitor. Sent by `choose` in src-tauri/src/region.rs.
type Screen = { monitor: string; place: Region };

const percent = (part: number) => `${part * 100}%`;
const within = (part: number) => Math.min(Math.max(part, 0), 1);
const at = (e: PointerEvent) => ({ x: within(e.clientX / window.innerWidth), y: within(e.clientY / window.innerHeight) });

// Covers the screen, so that a box can be drawn around the part that questions are about.
export default function RegionPicker() {
  const [screen, setScreen] = useState<Screen | null>(null);
  const [box, setBox] = useState<Region | null>(null); // in fractions of this window
  const [from, setFrom] = useState<{ x: number; y: number } | null>(null);

  function showSaved({ monitor, place }: Screen) {
    const saved = savedRegion(monitor);
    setBox(
      saved && {
        x: (saved.x - place.x) / place.width,
        y: (saved.y - place.y) / place.height,
        width: saved.width / place.width,
        height: saved.height / place.height,
      },
    );
  }

  function close() {
    setFrom(null);
    setBox(null);
    invoke("hide_panel"); // hides the window that asks
  }

  useEffect(() => {
    const listening = listen<Screen>("choose", ({ payload }) => {
      setFrom(null);
      setScreen(payload);
      showSaved(payload);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      listening.then((stop) => stop());
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  function start(e: PointerEvent) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setFrom(at(e));
  }

  function drawn(e: PointerEvent, from: { x: number; y: number }): Region {
    const to = at(e);
    return {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      width: Math.abs(from.x - to.x),
      height: Math.abs(from.y - to.y),
    };
  }

  // Leaves this box, and shows the saved one again.
  function giveUp() {
    setFrom(null);
    if (screen) showSaved(screen);
  }

  function finish(e: PointerEvent) {
    if (!from || !screen) return;
    const { x, y, width, height } = drawn(e, from);
    if (width * window.innerWidth < SMALLEST || height * window.innerHeight < SMALLEST) return giveUp();
    const { monitor, place } = screen;
    saveRegion(monitor, {
      x: place.x + x * place.width,
      y: place.y + y * place.height,
      width: width * place.width,
      height: height * place.height,
    });
    close();
  }

  return (
    <div id="region-picker" data-drawing={!!from}>
      <div
        className={box ? "sheet" : "sheet dim"}
        onPointerDown={start}
        onPointerMove={(e) => from && setBox(drawn(e, from))}
        onPointerUp={finish}
        onPointerCancel={giveUp}
      >
        {box && (
          <div
            className="box"
            style={{ left: percent(box.x), top: percent(box.y), width: percent(box.width), height: percent(box.height) }}
          />
        )}
      </div>
      <div className="bar">
        <span>Drag a box around what to read</span>
        <button
          onClick={() => {
            if (screen) saveRegion(screen.monitor, null);
            close();
          }}
        >
          Use the whole screen
        </button>
        <button onClick={close}>Cancel</button>
      </div>
    </div>
  );
}
