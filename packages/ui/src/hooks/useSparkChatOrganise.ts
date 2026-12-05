import { useCallback, useEffect, useState } from "react";
import {
  readOrganise,
  subscribeOrganise,
  updateOrganise,
  type ChatOrganise,
} from "@/lib/sparkChatOrganise.js";

export function useSparkChatOrganise(project: string): [ChatOrganise, (fn: (o: ChatOrganise) => ChatOrganise) => void] {
  const [state, setState] = useState<ChatOrganise>(() => readOrganise(project));
  useEffect(() => {
    const sync = () => setState(readOrganise(project));
    sync();
    return subscribeOrganise(sync);
  }, [project]);
  const update = useCallback((fn: (o: ChatOrganise) => ChatOrganise) => updateOrganise(project, fn), [project]);
  return [state, update];
}
