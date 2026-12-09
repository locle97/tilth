import { useEffect, useState } from "react";
import { FarmScene } from "./scene/FarmScene.tsx";

export function App() {
  const [fps, setFps] = useState(0);
  const [selected, setSelected] = useState(false);
  useEffect(() => {
    const t = setInterval(() => {
      setFps(Math.round(window.__tilth?.fps ?? 0));
      setSelected(!!window.__tilth?.selected);
    }, 500);
    return () => clearInterval(t);
  }, []);
  return (
    <div style={{ position: "fixed", inset: 0 }}>
      <FarmScene />
      <div style={{ position: "absolute", top: 8, left: 8, font: "13px system-ui", background: "#fffc", padding: "4px 8px", borderRadius: 4 }}>
        Tilth · spike 4 · <span data-testid="fps">{fps}</span> fps · barn {selected ? "selected" : "not selected"} (click it)
      </div>
    </div>
  );
}
