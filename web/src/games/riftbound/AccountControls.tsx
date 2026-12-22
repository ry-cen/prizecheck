import {
  AccountMenu,
  AccountSheetProvider,
  PhoneAccountButton,
  type AccountItem,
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

// Riftbound's account pages, for the desktop menu and the phone sheet alike: Settings goes here with its page (#944).
const ITEMS: AccountItem[] = [];

/** The signed-in collector's account button in Riftbound's header: a menu on desktop, a sheet on a phone. */
export function AccountControls({ onSignOut, ...collector }: Account) {
  const toast = useToast();
  const account = {
    ...collector,
    items: ITEMS,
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
