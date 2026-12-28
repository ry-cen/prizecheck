import { useReadOnEveryShow } from "../shell/keptRead";
import { useEffect, useRef, useState } from "react";
import { getDiscovery } from "../social_generated";
import { useDiscoverySaved } from "./discoverySaves";

/**
 * Whether the collector is visible beyond Friends, read on mount and again on every show when given activation, and
 * taken from each save of Open Discovery. Initial failure uses Stage 1 wording; a later failure keeps the last known
 * wording.
 */
export function useDiscoveryVisibility(active = false): {
  beyond: boolean;
  settled: boolean;
} {
  const [state, setState] = useState({
    beyond: false,
    settled: false,
  });
  const generation = useRef(0);
  const pending = useRef<AbortController | null>(null);
  function read() {
    const mine = ++generation.current;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    return getDiscovery(controller.signal)
      .then((settings) => {
        if (!controller.signal.aborted && mine === generation.current)
          setState({
            beyond: settings.visible_beyond_friends,
            settled: true,
          });
      })
      .catch(() => {
        if (!controller.signal.aborted && mine === generation.current)
          setState((current) => ({ ...current, settled: true }));
      });
  }
  useEffect(() => {
    void read();
    return () => {
      generation.current++;
      pending.current?.abort();
    };
  }, []);
  useReadOnEveryShow(active, () => void read());
  useDiscoverySaved((settings) => {
    // A read sent before the save may answer with the old setting.
    generation.current++;
    setState({ beyond: settings.visible_beyond_friends, settled: true });
  });
  return state;
}

/** Whether the collector is visible beyond Friends; false until known. */
export function useVisibleBeyondFriends(): boolean {
  return useDiscoveryVisibility().beyond;
}
