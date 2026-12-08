// Test helpers for the Firebase emulators (never the live project): fake Google sign-ins on the
// Auth emulator, and rules-free setup through firebase-admin (admins/{uid} is Console-only).
import { GoogleAuthProvider, signInWithCredential, signOut } from "firebase/auth";
import { auth } from "../src/lib/firebase";
import { getSession, startSession, subscribeSession, type Session } from "../src/Jeopardy/account/session";
import { adminDb } from "./admin";

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    console.error("These tests run only on the emulators: use the npm script (firebase emulators:exec).");
    process.exit(1);
}

startSession();

// Resolves when the session leaves "loading" for the given user (or signed-out)
function settled(predicate: (s: Session) => boolean): Promise<Session> {
    return new Promise((resolve) => {
        const check = () => {
            const s = getSession();
            if (predicate(s)) {
                stop();
                resolve(s);
            }
        };
        const stop = subscribeSession(check);
        check();
    });
}

export async function signInAs(uid: string, email: string, name = email.split("@")[0]): Promise<Session> {
    const token = JSON.stringify({ sub: uid, email, email_verified: true, name });
    await signInWithCredential(auth, GoogleAuthProvider.credential(token));
    return settled((s) => (s.kind === "ready" && s.account.uid === auth.currentUser?.uid) || (s.kind === "no-access" && s.uid === auth.currentUser?.uid));
}

export async function signOutAll() {
    await signOut(auth);
    await settled((s) => s.kind === "signed-out");
}

// Auth emulator uids come from `sub` only for new accounts; read the real one after sign-in
export const currentUid = () => auth.currentUser?.uid ?? "";

export async function makeAdmin(uid: string) {
    await adminDb.doc(`admins/${uid}`).set({ note: "test admin" });
}
