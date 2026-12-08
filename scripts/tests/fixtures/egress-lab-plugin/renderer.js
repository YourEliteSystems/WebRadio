import { labModuleValue } from "./module.js";

const state = {
  registered: false,
  module: labModuleValue === "lab-module-ok",
  style: false,
  image: false
};
window.__egressLabAssetState = state;

const link = document.createElement("link");
link.rel = "stylesheet";
link.href = new URL("./style.css", import.meta.url).href;
link.onload = () => { state.style = true; };
link.onerror = () => { state.style = false; };
document.head.appendChild(link);

const image = new Image();
image.alt = "Egress Lab";
image.onload = () => { state.image = true; };
image.onerror = () => { state.image = false; };
image.src = new URL("./image.svg", import.meta.url).href;
document.body.appendChild(image);

window.registerPlugin({
  id: "egress-lab-test",
  activate() {
    state.registered = true;
    return { ok: true };
  }
});
