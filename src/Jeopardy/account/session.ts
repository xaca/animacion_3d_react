import { GoogleAuthProvider, onAuthStateChanged, signInWithCredential, signInWithPopup, signInWithRedirect, signOut, type User } from "firebase/auth";
import { doc, getDoc, runTransaction, updateDoc } from "firebase/firestore";
import { useSyncExternalStore } from "react";
import { auth, db } from "../../lib/firebase";

// Teacher accounts. Google login (Firebase Auth) + three Firestore collections:
//   admins/{uid}     who is a system admin — created ONLY by hand in the Firebase Console
//   invites/{email}  written by the admin; accepted automatically on the first login
//   users/{uid}      the teacher account (autoApprove, active/disabled)
// The rules (firestore.rules) enforce all of it; this module only drives the screens.

export type UserDoc = {
    uid: string;
    email: string; // lowercase
    name: string;
    photoURL?: string;
    autoApprove: boolean; // publishes without the admin's review
    status: "active" | "disabled";
    invitedBy?: string;
    createdAt: number;
    lastLoginAt?: number;
};

export type InviteDoc = {
    email: string; // lowercase, also the doc id
    autoApprove: boolean;
    status: "pending" | "accepted" | "revoked";
    invitedBy: string;
    invitedByName?: string;
    note?: string;
    createdAt: number;
    acceptedAt?: number;
    acceptedUid?: string;
};

export type Account = UserDoc & { isAdmin: boolean };

export type Session =
    | { kind: "loading" }
    | { kind: "signed-out" }
    | { kind: "no-access"; uid: string; email: string; reason: "no-invite" | "revoked" | "disabled" | "error"; detail?: string }
    | { kind: "ready"; account: Account };

let session: Session = { kind: "loading" };
const listeners = new Set<() => void>();

function set(next: Session) {
    session = next;
    for (const l of listeners) l();
}

export const getSession = () => session;
export const currentAccount = (): Account | null => (session.kind === "ready" ? session.account : null);

// Who may publish straight to "approved" (the rules check the same)
export const canPublish = (a: Account | null = currentAccount()) => !!a && (a.isAdmin || a.autoApprove);
// Status every write from this account must carry: an edit of approved content goes back to review
export const writeStatus = (a: Account | null = currentAccount()): "approved" | "pending" => (canPublish(a) ? "approved" : "pending");

export function subscribeSession(l: () => void) {
    listeners.add(l);
    return () => {
        listeners.delete(l);
    };
}

export function useSession(): Session {
    return useSyncExternalStore(subscribeSession, getSession, getSession);
}

export function useAccount(): Account | null {
    const s = useSession();
    return s.kind === "ready" ? s.account : null;
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

// Loads (or creates, from a pending invite) the account of a signed-in Google user
export async function resolveAccount(user: User): Promise<Session> {
    const email = normalizeEmail(user.email ?? "");
    const uid = user.uid;
    if (!email) return { kind: "no-access", uid, email, reason: "error", detail: "La cuenta de Google no tiene correo." };

    const isAdmin = (await getDoc(doc(db, "admins", uid)).catch(() => null))?.exists() ?? false;
    const userRef = doc(db, "users", uid);
    const existing = await getDoc(userRef);
    const now = Date.now();

    if (existing.exists()) {
        const data = existing.data() as UserDoc;
        if (data.status === "disabled" && !isAdmin) return { kind: "no-access", uid, email, reason: "disabled" };
        const profile = { name: user.displayName ?? data.name, photoURL: user.photoURL ?? data.photoURL ?? "", lastLoginAt: now };
        await updateDoc(userRef, profile).catch((e) => console.warn("Could not update the profile", e));
        return { kind: "ready", account: { ...data, ...profile, isAdmin } };
    }

    const fresh = (autoApprove: boolean, invitedBy?: string): UserDoc => ({
        uid,
        email,
        name: user.displayName ?? email,
        photoURL: user.photoURL ?? "",
        autoApprove,
        status: "active",
        ...(invitedBy ? { invitedBy } : {}),
        createdAt: now,
        lastLoginAt: now,
    });

    // An admin without a users doc yet (first login after creating admins/{uid} in the Console)
    if (isAdmin) {
        const data = fresh(true);
        await runTransaction(db, async (tx) => {
            tx.set(userRef, data);
        });
        return { kind: "ready", account: { ...data, isAdmin } };
    }

    // First login from an invitation: accept it automatically and create the account
    const inviteRef = doc(db, "invites", email);
    try {
        const data = await runTransaction(db, async (tx) => {
            const inv = await tx.get(inviteRef);
            if (!inv.exists()) return "no-invite" as const;
            const invite = inv.data() as InviteDoc;
            if (invite.status === "revoked") return "revoked" as const;
            if (invite.status !== "pending") return "no-invite" as const;
            const created = fresh(invite.autoApprove, invite.invitedBy);
            tx.set(userRef, created);
            tx.update(inviteRef, { status: "accepted", acceptedAt: now, acceptedUid: uid });
            return created;
        });
        if (data === "no-invite" || data === "revoked") return { kind: "no-access", uid, email, reason: data };
        return { kind: "ready", account: { ...data, isAdmin: false } };
    } catch (e) {
        console.error("Could not accept the invitation", e);
        return { kind: "no-access", uid, email, reason: "error", detail: String(e) };
    }
}

let started = false;

// Starts following Firebase Auth (once). Host screens call it; players never do.
export function startSession() {
    if (started) return;
    started = true;
    onAuthStateChanged(auth, (user) => {
        if (!user) {
            set({ kind: "signed-out" });
            return;
        }
        set({ kind: "loading" });
        resolveAccount(user).then(set, (e) => {
            console.error("Could not load the account", e);
            set({ kind: "no-access", uid: user.uid, email: user.email ?? "", reason: "error", detail: String(e) });
        });
    });
}

// Re-reads the account (after the admin changes autoApprove, for example)
export async function refreshSession() {
    const user = auth.currentUser;
    if (user) set(await resolveAccount(user));
}

export async function signInWithGoogle() {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
        await signInWithPopup(auth, provider);
    } catch (e) {
        // Popups blocked (some phones / in-app browsers): fall back to a full-page redirect
        const code = (e as { code?: string }).code ?? "";
        if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
            await signInWithRedirect(auth, provider);
            return;
        }
        if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return;
        throw e;
    }
}

export async function signOutUser() {
    await signOut(auth);
}

// `npm run dev:emulators` only: fake Google users from the console, e.g. __devSignIn("profe@test.edu")
if ((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_EMULATORS === "1" && typeof window !== "undefined") {
    (window as unknown as { __devSignIn: (email: string) => Promise<unknown> }).__devSignIn = (email: string) =>
        signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true, name: email.split("@")[0] })));
}
