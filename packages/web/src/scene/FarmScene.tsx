import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { GRID_H, GRID_W, fitZoom, isoCameraPosition, tileToWorld } from "./grid.ts";

/**
 * Spike 4: an orthographic, isometric 16×12 grid of instanced tiles with one
 * clickable box. Coloured boxes only; art arrives in M6.
 */

export interface FrameStats {
  fps: number;
  frames: number;
  clicks: number;
  selected: boolean;
}

declare global {
  interface Window {
    __tilth?: FrameStats;
  }
}

function Tiles() {
  const ref = useRef<THREE.InstancedMesh>(null);
  const count = GRID_W * GRID_H;
  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    for (let y = 0; y < GRID_H; y++) {
      for (let x = 0; x < GRID_W; x++) {
        const i = y * GRID_W + x;
        const [wx, , wz] = tileToWorld(x, y);
        m.makeTranslation(wx, -0.05, wz);
        ref.current!.setMatrixAt(i, m);
        c.set((x + y) % 2 === 0 ? "#7da453" : "#739a4b");
        ref.current!.setColorAt(i, c);
      }
    }
    ref.current!.instanceMatrix.needsUpdate = true;
    if (ref.current!.instanceColor) ref.current!.instanceColor.needsUpdate = true;
  }, []);
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, count]} receiveShadow>
      <boxGeometry args={[0.96, 0.1, 0.96]} />
      <meshLambertMaterial />
    </instancedMesh>
  );
}

function Barn({ onClick, selected }: { onClick: () => void; selected: boolean }) {
  const [hover, setHover] = useState(false);
  const pos = tileToWorld(8, 6);
  return (
    <mesh
      position={[pos[0], 0.5, pos[2]]}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation();
        onClick();
      }}
      onPointerOver={() => setHover(true)}
      onPointerOut={() => setHover(false)}
      name="barn"
    >
      <boxGeometry args={[1, 1, 1]} />
      <meshLambertMaterial color={selected ? "#e9b949" : hover ? "#c4543f" : "#a8402f"} />
    </mesh>
  );
}

function IsoCamera() {
  const size = useThree((s) => s.size);
  const set = useThree((s) => s.set);
  const ref = useRef<THREE.OrthographicCamera>(null);
  useLayoutEffect(() => {
    const cam = ref.current!;
    cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
    set({ camera: cam });
  }, [set, size]);
  const [w, h] = [size.width / 2, size.height / 2];
  return (
    <orthographicCamera
      ref={ref}
      position={isoCameraPosition()}
      zoom={fitZoom(size.width, size.height)}
      left={-w}
      right={w}
      top={h}
      bottom={-h}
      near={0.1}
      far={200}
    />
  );
}

function Stats({ clicks, selected }: { clicks: number; selected: boolean }) {
  const acc = useRef({ frames: 0, windowStart: 0, windowFrames: 0, fps: 0 });
  useFrame(() => {
    const a = acc.current;
    const now = performance.now();
    if (a.windowStart === 0) a.windowStart = now;
    a.frames++;
    a.windowFrames++;
    if (now - a.windowStart >= 1000) {
      a.fps = (a.windowFrames * 1000) / (now - a.windowStart);
      a.windowFrames = 0;
      a.windowStart = now;
    }
    window.__tilth = { fps: a.fps, frames: a.frames, clicks, selected };
  });
  return null;
}

export function FarmScene() {
  const [clicks, setClicks] = useState(0);
  const [selected, setSelected] = useState(false);
  const light = useMemo(() => new THREE.Vector3(10, 20, 5), []);
  return (
    <Canvas orthographic frameloop="always" onPointerMissed={() => setSelected(false)} style={{ background: "#cfe3c3" }}>
      <IsoCamera />
      <ambientLight intensity={0.7} />
      <directionalLight position={light} intensity={1.6} />
      <Tiles />
      <Barn
        selected={selected}
        onClick={() => {
          setClicks((c) => c + 1);
          setSelected((s) => !s);
        }}
      />
      <Stats clicks={clicks} selected={selected} />
    </Canvas>
  );
}
