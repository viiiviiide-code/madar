import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import { DialogHost } from "./components/Dialog.jsx";
import LandingGate from "./components/LandingGate.jsx";
import "./styles.css";

createRoot(document.getElementById("root")).render(
  <ErrorBoundary>
    <LandingGate><App /></LandingGate>
    <DialogHost />
  </ErrorBoundary>
);
