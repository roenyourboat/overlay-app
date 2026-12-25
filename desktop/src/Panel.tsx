import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Answer, { toBlocks } from "./Answer";
import "./Panel.css";

const RAIL_AND_GLOW = 80; // the rolled-up window's height in src-tauri/src/panel.rs
const ROLL_UP_MS = 250; // just longer than the blind takes to roll up in Panel.css
const COPIED_MS = 1500;
const AUTO_HIDE_MS = 30_000;

// Asks about the screen each time "ask" is sent from the tray in src-tauri/src/lib.rs.
// A blind hangs from the menu bar. It drops when the answer starts, and grows with it.
export default function Panel() {
  const [answer, setAnswer] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [down, setDown] = useState(false);
  const [copy, setCopy] = useState("Copy");
  const cloth = useRef<HTMLDivElement>(null);
  const fitted = useRef(0);
  const hiding = useRef<number | undefined>(undefined);
  const blocks = toBlocks(answer, !done);
  const reading = !done && !blocks.length;

  useEffect(() => {
    let latest = 0; // so an earlier answer can't write into a newer one

    function ask() {
      const mine = ++latest;
      window.clearTimeout(hiding.current);
      setAnswer("");
      setProblem(null);
      setDone(false);
      setDown(false);
      setCopy("Copy");
      const onText = new Channel<string>();
      onText.onmessage = (text) => {
        if (mine === latest) setAnswer((sofar) => sofar + text);
      };
      invoke("ask_image", { onText })
        .catch((err) => {
          if (mine === latest) setProblem(String(err));
        })
        .finally(() => {
          if (mine === latest) setDone(true);
        });
    }

    const listening = listen("ask", ask);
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
  // question, so the rest of the answer can't bring back a blind that was rolled up.
  useLayoutEffect(() => {
    if (reading) return;
    let current = true;
    fit().then(() => {
      if (current) setDown(true);
    });
    return () => {
      current = false;
    };
  }, [reading]);

  // Makes more room as the answer grows.
  useLayoutEffect(() => {
    if (cloth.current && cloth.current.offsetHeight !== fitted.current) fit();
  }, [answer, problem, done]);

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

  function copyAnswer() {
    navigator.clipboard.writeText(answer.trim()).then(
      () => setCopy("Copied"),
      () => setCopy("Couldn't copy"),
    );
  }

  return (
    <div id="overlay-panel" data-reading={reading} data-down={down} data-problem={!!problem}>
      <div className="cloth" inert={!down}>
        {!reading && (
          <div className="answer" ref={cloth} style={{ maxHeight: window.screen.availHeight * 0.7 }}>
            {problem && <p role="alert">{problem}</p>}
            <Answer blocks={blocks} />
            {!answer && !problem && <p>The answer came back empty. Ask again from the menu bar.</p>}
          </div>
        )}
      </div>
      <div className="rail" data-tauri-drag-region="deep">
        {reading ? (
          <span role="status">Reading your screen</span>
        ) : (
          <>
            {answer && done ? <button onClick={copyAnswer}>{copy}</button> : <span />}
            <span className="grip" />
            <button onClick={rollUp}>Roll up</button>
          </>
        )}
      </div>
    </div>
  );
}
