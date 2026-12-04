/** Fake UI mocks drawn as SVG: the Dock schedule widget in two clearly different layouts, plus small screenshots for reviews. Greys only, one orange dot for late. */
const G = { bg: "#f6f6f4", line: "#d9dad6", ink: "#2a2d2b", mut: "#8a8d89", bar: "#bfc2bd", dark: "#2a2d2b", late: "#d9772b" };
const T = ({
  x,
  y,
  children,
  s = 11,
  w = 400,
  c = G.ink,
  a = "start",
}: {
  x: number;
  y: number;
  children: string;
  s?: number;
  w?: number;
  c?: string;
  a?: "start" | "middle" | "end";
}) => (
  <text x={x} y={y} fontSize={s} fontWeight={w} fill={c} textAnchor={a} fontFamily="Inter, system-ui, sans-serif">
    {children}
  </text>
);

/** Mock A: a timeline. One row per dock door, trucks as bars across the day. */
export function DockMockA({ w = 360, state = "default" }: { w?: number; state?: "default" | "late" | "empty" }) {
  const rows = [
    [
      "Door 1",
      [
        [40, 90, "PO 7741"],
        [160, 70, "PO 7752"],
      ],
    ],
    ["Door 2", [[90, 120, "PO 7760"]]],
    [
      "Door 3",
      [
        [20, 60, "PO 7733"],
        [200, 80, "PO 7771"],
      ],
    ],
    ["Door 4", [[130, 100, "PO 7748"]]],
  ] as const;
  return (
    <svg viewBox="0 0 360 250" width={w} role="img" aria-label="Mock A: timeline by door">
      <rect width="360" height="250" rx="10" fill={G.bg} stroke={G.line} />
      <T x={16} y={26} s={13} w={650}>
        Dock schedule
      </T>
      <T x={344} y={26} a="end" c={G.mut}>
        Today
      </T>
      <line x1="16" x2="344" y1="38" y2="38" stroke={G.line} />
      {["08", "10", "12", "14", "16"].map((h, i) => (
        <g key={h}>
          <T x={76 + i * 62} y={56} c={G.mut} s={9} a="middle">{`${h}:00`}</T>
          <line x1={76 + i * 62} x2={76 + i * 62} y1="62" y2="214" stroke={G.line} strokeDasharray="2 3" />
        </g>
      ))}
      {state !== "empty" &&
        rows.map(([d, bars], r) => (
          <g key={d}>
            <T x={16} y={90 + r * 36} c={G.mut} s={10}>
              {d}
            </T>
            {bars.map(([x, bw, po]) => (
              <g key={po}>
                <rect
                  x={64 + x}
                  y={74 + r * 36}
                  width={bw}
                  height="24"
                  rx="5"
                  fill={state === "late" && po === "PO 7760" ? G.late : G.bar}
                />
                <T x={64 + x + 8} y={90 + r * 36} s={9} c={state === "late" && po === "PO 7760" ? "#fff" : G.ink}>
                  {po}
                </T>
              </g>
            ))}
          </g>
        ))}
      {state === "empty" && (
        <T x={180} y={140} a="middle" c={G.mut} s={12}>
          No trucks scheduled today
        </T>
      )}
      <line x1="196" x2="196" y1="62" y2="214" stroke={G.dark} strokeWidth="1.5" />
      <T x={196} y={230} s={9} a="middle" c={G.dark}>
        now 12:20
      </T>
    </svg>
  );
}
/** Mock B: three columns of cards, by how soon a truck arrives. */
export function DockMockB({ w = 360, state = "default" }: { w?: number; state?: "default" | "late" | "empty" }) {
  const cols = [
    ["Arriving now", [["Acme Metals", "PO 7760 · Door 2", state === "late" ? "40 min late" : "on time"]]],
    [
      "Next 2 hours",
      [
        ["Brightline", "PO 7748 · Door 4", "14:05"],
        ["Nord Parts", "PO 7752 · Door 1", "14:40"],
      ],
    ],
    ["Later today", [["Kestrel", "PO 7771 · Door 3", "16:10"]]],
  ] as const;
  return (
    <svg viewBox="0 0 360 250" width={w} role="img" aria-label="Mock B: cards by arrival">
      <rect width="360" height="250" rx="10" fill={G.bg} stroke={G.line} />
      <T x={16} y={26} s={13} w={650}>
        Dock schedule
      </T>
      <T x={344} y={26} a="end" c={G.mut}>
        5 trucks today
      </T>
      {state !== "empty" ? (
        cols.map(([title, cards], c) => (
          <g key={title}>
            <T x={16 + c * 112} y={54} s={10} c={G.mut} w={600}>
              {title}
            </T>
            {cards.map(([n, po, t], i) => (
              <g key={po}>
                <rect x={16 + c * 112} y={64 + i * 70} width="104" height="62" rx="8" fill="#fff" stroke={G.line} />
                <T x={24 + c * 112} y={84 + i * 70} s={10.5} w={600}>
                  {n}
                </T>
                <T x={24 + c * 112} y={99 + i * 70} s={9} c={G.mut}>
                  {po}
                </T>
                {t.includes("late") ? (
                  <g>
                    <circle cx={28 + c * 112} cy={115 + i * 70} r="3.5" fill={G.late} />
                    <T x={36 + c * 112} y={118 + i * 70} s={9.5} w={600}>
                      {t}
                    </T>
                  </g>
                ) : (
                  <T x={24 + c * 112} y={118 + i * 70} s={9.5} w={600}>
                    {t}
                  </T>
                )}
              </g>
            ))}
          </g>
        ))
      ) : (
        <T x={180} y={140} a="middle" c={G.mut} s={12}>
          No trucks scheduled today
        </T>
      )}
    </svg>
  );
}
export const MOCKS = {
  a: {
    Comp: DockMockA,
    name: "Mock A: timeline by door",
    desc: "One row per dock door with each truck as a bar across the day. Best for seeing door conflicts at a glance.",
  },
  b: {
    Comp: DockMockB,
    name: "Mock B: cards by arrival",
    desc: "Trucks as cards in three columns by how soon they arrive. Best for a wall screen read from a distance.",
  },
} as const;
