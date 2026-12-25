import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import Panel from "./Panel";
import RegionPicker from "./RegionPicker";
import Updates from "./Updates";

function Router() {
  if (window.location.hash === "#/overlay") {
    return <Panel />;
  }
  if (window.location.hash === "#/region") {
    return <RegionPicker />;
  }
  return (
    <>
      <Updates />
      <App />
    </>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Router />
  </React.StrictMode>,
);
