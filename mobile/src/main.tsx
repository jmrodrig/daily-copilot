import { createRoot } from "react-dom/client";

import App from "./App";
import { ToastProvider } from "./components/ui";
import { SpaceProvider } from "./lib/space";
import { MobileVoiceProvider } from "./lib/voiceContext";
import "./index.css";

// No StrictMode: its double-mounted effects would push every back-stack layer twice in development.
createRoot(document.getElementById("root")!).render(
  <SpaceProvider>
    <ToastProvider>
      <MobileVoiceProvider>
        <App />
      </MobileVoiceProvider>
    </ToastProvider>
  </SpaceProvider>,
);
