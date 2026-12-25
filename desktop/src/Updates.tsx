import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// Matches Found in src-tauri/src/update.rs.
type Found = { current: string; newer: string | null };

type State = { step: "idle" | "checking" | "installing" } | { step: "found"; found: Found } | { step: "problem"; message: string };

// What "Check for updates…" in the tray's menu found, at the top of the main window.
export default function Updates() {
  const [state, setState] = useState<State>({ step: "idle" });
  const busy = useRef(false); // so a second click on the menu item doesn't start again

  async function run(step: "checking" | "installing") {
    if (busy.current) return;
    busy.current = true;
    setState({ step });
    try {
      if (step === "checking") setState({ step: "found", found: await invoke<Found>("check_update") });
      else await invoke("install_update"); // the app restarts before this returns
    } catch (err) {
      setState({ step: "problem", message: String(err) });
    } finally {
      busy.current = false;
    }
  }

  useEffect(() => {
    const listening = listen("check-updates", () => void run("checking"));
    return () => void listening.then((stop) => stop());
  }, []);

  return (
    <div role="status" className="updates">
      {state.step === "checking" && <p>Checking for updates…</p>}
      {state.step === "installing" && <p>Updating… Overlay will restart by itself.</p>}
      {state.step === "found" && !state.found.newer && <p>Overlay {state.found.current} is up to date.</p>}
      {state.step === "found" && state.found.newer && (
        <>
          <p>
            Overlay {state.found.newer} is ready. You have {state.found.current}.
          </p>
          <button onClick={() => run("installing")}>Update and restart</button>
        </>
      )}
      {state.step === "problem" && (
        <>
          <p>{state.message}</p>
          <button onClick={() => run("checking")}>Check again</button>
        </>
      )}
    </div>
  );
}
