// Stands in for @clerk/react in the browser checks. A "test-user" cookie says who is signed in.
import type { ReactNode } from "react";

const signedIn = () => /(?:^|; )test-user=[^;]+/.test(document.cookie);

const clerk = {
  addListener: () => () => {},
  openUserProfile: () => { document.body.dataset.userProfile = "open"; },
  signOut: async ({ redirectUrl }: { redirectUrl: string }) => {
    document.cookie = "test-user=; path=/; max-age=0";
    window.location.assign(redirectUrl);
  },
};

export const publishableKeyFromHost = () => "pk_test_browser_checks";
export const useClerk = () => clerk;
export const ClerkProvider = ({ children }: { children: ReactNode }) => <>{children}</>;
export const Show = ({ when, children }: { when: "signed-in" | "signed-out"; children: ReactNode }) =>
  (when === "signed-in") === signedIn() ? <>{children}</> : null;
export const SignIn = () => <p>Sign-in form placeholder</p>;
export const SignUp = () => <p>Sign-up form placeholder</p>;
