import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import Panel from "./Panel";

function Router() {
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
