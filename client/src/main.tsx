import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { removeLegacyBrowserData } from "./lib/config";

removeLegacyBrowserData();

createRoot(document.getElementById("root")!).render(<App />);
