import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./index.css";

// Deliberately not wrapped in <React.StrictMode>: in development StrictMode
// double-invokes effects, and every effect here is a billed Claude call with a
// live web search behind it. The error boundary inside App.jsx does the job
// StrictMode would otherwise be helping with.
createRoot(document.getElementById("root")).render(<App />);
