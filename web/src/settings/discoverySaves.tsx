import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  setDiscovery,
  type DiscoverySettings,
  type SetDiscovery,
} from "../social_generated";

type Listener = (settings: DiscoverySettings) => void;

const Listeners = createContext<Set<Listener>>(new Set<Listener>());

/** Carries one account's Open Discovery saves to every part of the app that shows the setting. Key it by account, so
 * an answer that arrives after another collector signs in reaches nobody. */
export function DiscoverySaves({ children }: { children: ReactNode }) {
  const [listeners] = useState(() => new Set<Listener>());
  return <Listeners.Provider value={listeners}>{children}</Listeners.Provider>;
}

/** Saves an Open Discovery change and, once it is saved, tells everyone listening, even if the caller has unmounted. */
export function useSaveDiscovery() {
  const listeners = useContext(Listeners);
  return useCallback(
    async (body: SetDiscovery) => {
      const settings = await setDiscovery(body);
      for (const listener of [...listeners]) listener(settings);
      return settings;
    },
    [listeners]
  );
}

/** Runs `onSaved` with the saved settings after each save anywhere in the app. */
export function useDiscoverySaved(onSaved: Listener) {
  const listeners = useContext(Listeners);
  const callback = useRef(onSaved);
  callback.current = onSaved;
  useEffect(() => {
    const listener: Listener = (settings) => callback.current(settings);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, [listeners]);
}
