/** Hooks the app registers so the walkthrough can drive the map and the inbox. */
export const ui = {
  jump: (_project: string, _wf?: string, _node?: string) => {},
  openAsk: (_id: string) => {},
  /** Zoom the map out to all projects. */
  mapTop: () => {
    for (let k = 0; k < 4; k++) {
      const b = document.querySelector<HTMLButtonElement>("[data-testid=zoom-out]");
      if (b && !b.disabled) b.click();
    }
  },
  zoomIn: () => {
    const b = document.querySelector<HTMLButtonElement>("[data-testid=zoom-in]");
    if (b && !b.disabled) b.click();
  },
};
