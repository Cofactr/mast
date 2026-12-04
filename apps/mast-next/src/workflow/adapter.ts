import type { CanvasHints, WfFile } from "../concepts/next/wf/schema";
import type { Definition, Layout } from "./index.ts";

/** The drawing that goes with a definition: node positions, plus the hand-tuned canvas hints some presets carry. */
export type DefinitionLayout = Layout & { canvas?: CanvasHints };

/** The workflow editor edits a file that also holds its drawing. The module's `Definition` keeps the drawing out, so this splits them. */
export function toDefinition(f: WfFile): Definition {
  const { canvas: _canvas, ...rest } = structuredClone(f);
  void _canvas;
  return rest as unknown as Definition;
}
export const layoutOf = (f: WfFile, positions: Layout["positions"] = {}): DefinitionLayout => ({
  positions,
  ...(f.canvas ? { canvas: structuredClone(f.canvas) } : {}),
});
/** Put a definition and its drawing back together as the editor's file. */
export function toWfFile(d: Definition, layout?: DefinitionLayout): WfFile {
  return { ...structuredClone(d), ...(layout?.canvas ? { canvas: structuredClone(layout.canvas) } : {}) } as unknown as WfFile;
}
