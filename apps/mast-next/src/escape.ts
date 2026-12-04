import { useEffect, useRef } from "react";

/** Open layers (palette, menus, popovers), innermost last. One Escape closes only the last. */
const stack: { close: () => void }[] = [];
if (typeof window !== "undefined")
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || stack.length === 0) return;
      e.stopPropagation();
      e.preventDefault();
      stack[stack.length - 1].close();
    },
    true,
  );
/** While `active`, Escape closes this layer, but only when no layer opened after it is still open. */
export function useEscapeLayer(close: () => void, active = true) {
  const ref = useRef(close);
  ref.current = close;
  useEffect(() => {
    if (!active) return;
    const layer = { close: () => ref.current() };
    stack.push(layer);
    return () => {
      const i = stack.indexOf(layer);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [active]);
}
