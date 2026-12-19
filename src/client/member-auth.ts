import { initializeApp, getApps } from "firebase/app";
import {
  GoogleAuthProvider,
  browserPopupRedirectResolver,
  createUserWithEmailAndPassword,
  inMemoryPersistence,
  initializeAuth,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type Auth,
} from "firebase/auth";

const authHost = document.querySelector<HTMLElement>("[data-member-auth]");
const logoutButton = document.querySelector<HTMLButtonElement>(
  "[data-member-logout]",
);

function setStatus(
  el: HTMLElement | null,
  message: string,
  tone: "info" | "error" | "success" = "info",
) {
  if (!el) return;
  el.textContent = message;
  el.dataset["tone"] = tone;
  el.hidden = !message;
}

if (logoutButton) {
  const logoutStatus = document.querySelector<HTMLElement>(
    "[data-member-logout-status]",
  );
  logoutButton.addEventListener("click", async () => {
    const csrf = logoutButton.dataset["memberCsrf"] ?? "";
    logoutButton.disabled = true;
    try {
      const res = await fetch("/api/auth/member/logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Member-CSRF": csrf,
        },
        body: "{}",
      });
      if (!res.ok) throw new Error("Sign-out failed.");
      window.location.reload();
    } catch {
      logoutButton.disabled = false;
      setStatus(
        logoutStatus,
        "Could not sign out right now. Refresh the page and try again.",
        "error",
      );
    }
  });
}

if (authHost) {
  const apiKey = authHost.dataset["firebaseApiKey"] ?? "";
  const authDomain = authHost.dataset["firebaseAuthDomain"] ?? "";
  const projectId = authHost.dataset["firebaseProjectId"] ?? "";
  const statusEl = authHost.querySelector<HTMLElement>(
    "[data-member-auth-status]",
  );
  const googleBtn = authHost.querySelector<HTMLButtonElement>(
    "[data-member-google]",
  );
  const emailForm = authHost.querySelector<HTMLFormElement>(
    "[data-member-email-form]",
  );
  const modeTabs = [
    ...authHost.querySelectorAll<HTMLButtonElement>("[data-member-auth-mode]"),
  ];
  const nameField = authHost.querySelector<HTMLElement>(
    "[data-member-name-field]",
  );
  const submitBtn = authHost.querySelector<HTMLButtonElement>(
    "[data-member-email-submit]",
  );
  const resetBtn = authHost.querySelector<HTMLButtonElement>(
    "[data-member-reset-password]",
  );

  let mode: "signin" | "signup" = "signup";
  let firebaseAuth: Auth | null = null;

  const ensureAuth = (): Auth => {
    if (firebaseAuth) return firebaseAuth;
    const app =
      getApps().find((a) => a.name === "true-hive-member") ??
      initializeApp({ apiKey, authDomain, projectId }, "true-hive-member");
    firebaseAuth = initializeAuth(app, {
      persistence: inMemoryPersistence,
      popupRedirectResolver: browserPopupRedirectResolver,
    });
    return firebaseAuth;
  };

  const syncMode = (nextMode: "signin" | "signup") => {
    mode = nextMode;
    for (const tab of modeTabs) {
      tab.setAttribute(
        "aria-pressed",
        String(tab.dataset["memberAuthMode"] === mode),
      );
    }
    if (nameField) nameField.hidden = mode !== "signup";
    if (submitBtn) {
      submitBtn.textContent =
        mode === "signup"
          ? "Create Free Account (+50 Hive Points)"
          : "Sign In to Hive Rewards";
    }
    if (resetBtn) resetBtn.hidden = mode !== "signin";
    setStatus(statusEl, "");
  };

  for (const tab of modeTabs) {
    tab.addEventListener("click", () => {
      const target =
        tab.dataset["memberAuthMode"] === "signin" ? "signin" : "signup";
      syncMode(target);
    });
  }
  syncMode("signup");

  const completeServerLogin = async (
    idToken: string,
    displayName?: string | null,
  ) => {
    const res = await fetch("/api/auth/member/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idToken,
        ...(displayName ? { displayName } : {}),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: { message?: string };
      signupBonusAwarded?: number;
    };
    if (!res.ok) {
      throw new Error(data.error?.message ?? "Sign-in could not be completed.");
    }
    setStatus(
      statusEl,
      data.signupBonusAwarded && data.signupBonusAwarded > 0
        ? `Welcome to Hive Rewards! +${data.signupBonusAwarded} Hive Points added to your Honeycomb card…`
        : "Signed in! Loading your Honeycomb card…",
      "success",
    );
    window.location.reload();
  };

  googleBtn?.addEventListener("click", async () => {
    if (!apiKey || !projectId) {
      setStatus(
        statusEl,
        "Firebase sign-in is not configured in this environment.",
        "error",
      );
      return;
    }
    googleBtn.disabled = true;
    setStatus(statusEl, "Opening Google sign-in…", "info");
    try {
      const auth = ensureAuth();
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      const cred = await signInWithPopup(auth, provider);
      const token = await cred.user.getIdToken(true);
      await completeServerLogin(token, cred.user.displayName);
      await signOut(auth).catch(() => {});
    } catch (error) {
      googleBtn.disabled = false;
      setStatus(
        statusEl,
        error instanceof Error
          ? error.message
          : "Google sign-in was cancelled or unavailable.",
        "error",
      );
    }
  });

  emailForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!emailForm.reportValidity()) return;
    if (!apiKey || !projectId) {
      setStatus(
        statusEl,
        "Firebase sign-in is not configured in this environment.",
        "error",
      );
      return;
    }
    const data = new FormData(emailForm);
    const email = String(data.get("email") ?? "").trim();
    const password = String(data.get("password") ?? "");
    const firstName = String(data.get("firstName") ?? "").trim();

    if (submitBtn) submitBtn.disabled = true;
    setStatus(
      statusEl,
      mode === "signup" ? "Creating your free account…" : "Signing in…",
      "info",
    );
    try {
      const auth = ensureAuth();
      if (mode === "signup") {
        const cred = await createUserWithEmailAndPassword(
          auth,
          email,
          password,
        );
        await sendEmailVerification(cred.user);
        await signOut(auth).catch(() => {});
        setStatus(
          statusEl,
          "Account created! Check your inbox and click the verification link, then sign in above to unlock your +50 Hive Points welcome bonus.",
          "success",
        );
        syncMode("signin");
        if (submitBtn) submitBtn.disabled = false;
        return;
      }
      const cred = await signInWithEmailAndPassword(auth, email, password);
      if (!cred.user.emailVerified) {
        await sendEmailVerification(cred.user).catch(() => {});
        await signOut(auth).catch(() => {});
        setStatus(
          statusEl,
          "Please verify your email first — we just sent a fresh verification link to your inbox.",
          "error",
        );
        if (submitBtn) submitBtn.disabled = false;
        return;
      }
      const token = await cred.user.getIdToken(true);
      await completeServerLogin(token, firstName || cred.user.displayName);
      await signOut(auth).catch(() => {});
    } catch (error) {
      if (submitBtn) submitBtn.disabled = false;
      const code =
        error && typeof error === "object" && "code" in error
          ? String(error.code)
          : "";
      const friendly =
        code === "auth/email-already-in-use"
          ? "An account with this email already exists — switch to Sign In above."
          : code === "auth/weak-password"
            ? "Choose a password of at least 6 characters."
            : code === "auth/invalid-credential" ||
                code === "auth/wrong-password" ||
                code === "auth/user-not-found"
              ? "Email or password did not match. Try again or reset your password."
              : error instanceof Error
                ? error.message
                : "Sign-in failed. Please try again.";
      setStatus(statusEl, friendly, "error");
    }
  });

  resetBtn?.addEventListener("click", async () => {
    const emailInput = emailForm?.querySelector<HTMLInputElement>(
      'input[name="email"]',
    );
    const email = emailInput?.value.trim() ?? "";
    if (!email) {
      setStatus(
        statusEl,
        "Enter your email address above first, then click Reset password.",
        "error",
      );
      emailInput?.focus();
      return;
    }
    try {
      const auth = ensureAuth();
      await sendPasswordResetEmail(auth, email);
      setStatus(
        statusEl,
        "Password reset link sent — check your inbox.",
        "success",
      );
    } catch {
      setStatus(
        statusEl,
        "Could not send password reset email right now. Check the address and try again.",
        "error",
      );
    }
  });
}
