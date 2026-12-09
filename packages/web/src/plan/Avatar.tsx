const COLORS = ["#7b5aa6", "#c06a3a", "#3a7d8c", "#3e6a2a", "#a8486b", "#4c6bb0", "#8a7a2c", "#5a8a5a"];
const FIXED: Record<string, string> = { wren: COLORS[0]!, tansy: COLORS[1]!, fitch: COLORS[2]!, foreman: COLORS[3]!, juniper: COLORS[4]!, pip: COLORS[5]! };

export function colorOf(agent: string): string {
  if (FIXED[agent]) return FIXED[agent]!;
  let h = 0;
  for (const ch of agent) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length]!;
}

export function Avatar({ agent, name, size = 26 }: { agent: string; name: string; size?: number }) {
  return (
    <span className="avatar" style={{ background: colorOf(agent), width: size, height: size, fontSize: size * 0.46 }} aria-hidden>
      {(agent === "foreman" ? "L" : name.charAt(0)).toUpperCase()}
    </span>
  );
}
