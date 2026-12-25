import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Answer, { toBlocks } from "./Answer";
import { type Look, OPACITY, SIZE, USUAL_SIZE, saveLook, savedLook } from "./look";
import { savedRegion } from "./regions";
import "./Panel.css";

const RAIL_AND_GLOW = 80; // the rolled-up window's height in src-tauri/src/panel.rs
const ROLL_UP_MS = 250; // just longer than the blind takes to roll up in Panel.css
const COPIED_MS = 1500;
const AUTO_HIDE_MS = 30_000;
const EARLIER = 4; // answers kept besides the newest one, until the app quits

// Asks about the screen each time "ask" is sent from the tray in src-tauri/src/lib.rs.
// A blind hangs from the menu bar. It drops when the answer starts, and grows with it.
export default function Panel() {
  const [asked, setAsked] = useState(0); // how many questions so far
  const [answer, setAnswer] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [down, setDown] = useState(false);
  const [copy, setCopy] = useState("Copy");
  const [earlier, setEarlier] = useState<string[]>([]);
  const [back, setBack] = useState(0); // how many answers before the newest one is showing
  const [look, setLook] = useState(savedLook);
  const [settings, setSettings] = useState(false);
  const [partly, setPartly] = useState(false); // about a chosen part of the screen
  const cloth = useRef<HTMLDivElement>(null);
  const fitted = useRef(0);
  const hiding = useRef<number | undefined>(undefined);
  const newest = toBlocks(answer, !done);
  const reading = !done && !newest.length;
  const shown = back ? earlier[earlier.length - back] : answer;

  useEffect(() => {
    let latest = 0; // so an earlier answer can't write into a newer one
    let whole = ""; // the last answer, once it has all come

    function ask(monitor: string) {
      const mine = ++latest;
      const region = savedRegion(monitor);
      setPartly(!!region);
      window.clearTimeout(hiding.current);
      if (whole) {
        const kept = whole;
        setEarlier((sofar) => [...sofar, kept].slice(-EARLIER));
      }
      whole = "";
      let coming = "";
      setAsked(mine);
      setBack(0);
      setSettings(false);
      setAnswer("");
      setProblem(null);
      setDone(false);
      setDown(false);
      setCopy("Copy");
      const onText = new Channel<string>();
      onText.onmessage = (text) => {
        if (mine !== latest) return;
        coming += text;
        setAnswer(coming);
      };
      invoke("ask_image", { onText, region })
        .then(() => {
          if (mine === latest) whole = coming;
        })
        .catch((err) => {
          if (mine === latest) setProblem(String(err));
        })
        .finally(() => {
          if (mine === latest) setDone(true);
        });
    }

    const listening = listen<string>("ask", (event) => ask(event.payload));
    return () => {
      latest = -1;
      listening.then((stop) => stop());
    };
  }, []);

  function fit() {
    fitted.current = cloth.current?.offsetHeight ?? 0;
    return invoke("fit_panel", { height: fitted.current + RAIL_AND_GLOW }).catch(console.error);
  }

  // Makes room for the start of the answer, then drops the blind into it. Only once for each
  // question, so the rest of the answer can't bring back a blind that was rolled up. A reply can
  // come before "Reading your screen" is drawn, so this goes by the question as well.
  useLayoutEffect(() => {
    if (reading) return;
    let current = true;
    fit().then(() => {
      if (current) setDown(true);
    });
    return () => {
      current = false;
    };
  }, [reading, asked]);

  // Makes more room as the answer grows, and fits another answer or another look.
  useLayoutEffect(() => {
    if (!reading && cloth.current?.offsetHeight !== fitted.current) fit();
  }, [reading, answer, problem, done, back, look, settings]);

  useEffect(() => {
    if (copy === "Copy") return;
    const reset = window.setTimeout(() => setCopy("Copy"), COPIED_MS);
    return () => window.clearTimeout(reset);
  }, [copy]);

  function rollUp() {
    setDown(false);
    window.clearTimeout(hiding.current);
    hiding.current = window.setTimeout(() => invoke("hide_panel"), ROLL_UP_MS);
  }

  // Rolls up by itself some time after the answer ends, counting again from the start whenever
  // the pointer is over the panel. A problem stays, because it can take a while to act on.
  // The count waits until the answer can be seen: with an app in full screen in front, it can't.
  // Goes by the clock, because the system can slow a page's timers down.
  useEffect(() => {
    if (!done || !down || !answer || problem) return;
    let current = true;
    let hideAt = document.hidden ? undefined : Date.now() + AUTO_HIDE_MS;
    const tick = window.setInterval(async () => {
      if (!hideAt && document.hidden) return;
      const over = await invoke<boolean>("pointer_over_panel").catch(() => false);
      if (over || !hideAt) hideAt = Date.now() + AUTO_HIDE_MS;
      else if (current && Date.now() >= hideAt) rollUp();
    }, 1000);
    return () => {
      current = false;
      window.clearInterval(tick);
    };
  }, [done, down, answer, problem]);

  useEffect(() => {
    if (!down) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") rollUp();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [down]);

  function turn(to: number) {
    setBack(to);
    setCopy("Copy");
  }

  function change(part: Partial<Look>) {
    const next = { ...look, ...part };
    setLook(next);
    saveLook(next);
  }

  function copyAnswer() {
    navigator.clipboard.writeText(shown.trim()).then(
      () => setCopy("Copied"),
      () => setCopy("Couldn't copy"),
    );
  }

  const style = { "--size": look.size / USUAL_SIZE, "--solid": look.opacity / 100 } as CSSProperties;

  return (
    <div id="overlay-panel" data-reading={reading} data-down={down} data-problem={!!problem && !back} style={style}>
      <div className="cloth" ref={cloth} inert={!down}>
        {!reading && (
          <div key={back} className="answer" style={{ maxHeight: window.screen.availHeight * 0.7 }}>
            {problem && !back && <p role="alert">{problem}</p>}
            <Answer blocks={back ? toBlocks(shown, false) : newest} />
            {!shown && !problem && <p>The answer came back empty. Ask again from the menu bar.</p>}
          </div>
        )}
        {!reading && settings && (
          <div className="settings" id="settings">
            <span>Text</span>
            <button aria-label="Smaller text" disabled={look.size <= SIZE.min} onClick={() => change({ size: look.size - SIZE.step })}>
              A&minus;
            </button>
            <button aria-label="Larger text" disabled={look.size >= SIZE.max} onClick={() => change({ size: look.size + SIZE.step })}>
              A+
            </button>
            <label>
              Opacity
              <input type="range" {...OPACITY} value={look.opacity} onChange={(e) => change({ opacity: e.target.valueAsNumber })} />
            </label>
          </div>
        )}
      </div>
      <div className="rail" data-tauri-drag-region="deep">
        {reading ? (
          <span role="status">Reading your {partly ? "chosen area" : "screen"}</span>
        ) : (
          <>
            {earlier.length > 0 && (
              <>
                <button className="arrow" aria-label="Earlier answer" disabled={back === earlier.length} onClick={() => turn(back + 1)}>
                  &lsaquo;
                </button>
                <span className="place">{earlier.length + 1 - back} of {earlier.length + 1}</span>
                <button className="arrow" aria-label="Later answer" disabled={back === 0} onClick={() => turn(back - 1)}>
                  &rsaquo;
                </button>
              </>
            )}
            {shown && (done || back > 0) && <button onClick={copyAnswer}>{copy}</button>}
            <span className="grip" />
            <button
              aria-label="Text size and opacity"
              aria-expanded={settings}
              aria-controls="settings"
              onClick={() => setSettings(!settings)}
            >
              Aa
            </button>
            <button onClick={rollUp}>Roll up</button>
          </>
        )}
      </div>
    </div>
  );
}
