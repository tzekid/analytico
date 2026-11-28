import { prepareControls } from "./dom.js";

// Capture server markup before custom-element registration upgrades it.
prepareControls(document);
import("./app.js");
