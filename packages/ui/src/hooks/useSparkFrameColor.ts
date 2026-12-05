import { useEffect, useState } from "react";
import {
  applyFrameColorTheme,
  readProjectFrameColor,
  resolveFrameColorTheme,
  subscribeFrameColors,
} from "@/lib/sparkFrameColor.js";

/** Applies the colour of the current project to the whole window and returns it. */
export function useSparkFrameColor(projectKey: string | undefined): string {
  const [color, setColor] = useState(() => readProjectFrameColor(projectKey));
  useEffect(() => {
    const sync = () => setColor(readProjectFrameColor(projectKey));
    sync();
    return subscribeFrameColors(sync);
  }, [projectKey]);
  useEffect(() => {
    applyFrameColorTheme(document.documentElement, resolveFrameColorTheme(color));
  }, [color]);
  return color;
}
