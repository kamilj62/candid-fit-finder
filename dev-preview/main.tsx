import React from "react";
import ReactDOM from "react-dom/client";
import "../src/index.css";
import VisualPreview from "../src/dev-preview/VisualPreview";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <VisualPreview />
  </React.StrictMode>,
);
