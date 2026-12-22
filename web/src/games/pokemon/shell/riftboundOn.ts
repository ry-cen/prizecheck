import { createContext, useEffect, useState } from "react";

/** Whether this site has Riftbound on, so the headers offer the switch to it. The shell asks and provides it. */
export const RiftboundOn = createContext(false);

/** Asks the gateway once. False until it says so, and when it can't be asked. */
export function useRiftboundOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    fetch("/auth/riftbound", { credentials: "same-origin" }).then(
      (response) => setOn(response.status === 204),
      () => undefined
    );
  }, []);
  return on;
}
