import { Settings } from "lucide-react";
import {
  AccountMenu,
  AccountSheetProvider,
  PhoneAccountButton,
} from "../../shell/AccountSheet";
import { SIGN_OUT_FAILED } from "../../shell/session";
import { useToast } from "../../ui/Toast";

export type Account = {
  email: string | null;
  name: string | null;
  image: string | null;
  /** Resolves false when sign-out failed; the header then says so in a toast. */
  onSignOut: () => Promise<boolean>;
};

/** The signed-in collector's account button in Riftbound's header: a menu on desktop, a sheet on a phone. */
export function AccountControls({
  onSignOut,
  settings,
  ...collector
}: Account & {
  /** The Settings page, when the entry has one. */
  settings?: { current: boolean; onSelect: () => void };
}) {
  const toast = useToast();
  const account = {
    ...collector,
    items: settings ? [{ label: "Settings", icon: Settings, ...settings }] : [],
    onSignOut: () =>
      void onSignOut().then((done) => {
        if (!done) toast.show(SIGN_OUT_FAILED);
      }),
  };
  return (
    <>
      <div className="phone:hidden">
        <AccountMenu {...account} />
      </div>
      <AccountSheetProvider {...account}>
        <PhoneAccountButton />
      </AccountSheetProvider>
    </>
  );
}
