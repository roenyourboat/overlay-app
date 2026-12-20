import React, { useEffect } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import Panel from "./Panel";

function Router() {
  useEffect(() => {
    const handleHashChange = () => {
      if (window.location.hash === "#/overlay") {
        window.close();
      }
    };
    window.addEventListener("hashchange", handleHashChange);
    handleHashChange(); // Check on mount
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  if (window.location.hash === "#/overlay") {
    return <Panel />;
  }
  return <App />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Router />
  </React.StrictMode>,
);
