import { initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";

// Web config is safe to ship to the browser: access is controlled by firestore.rules
const firebaseConfig = {
    apiKey: "AIzaSyBoibwHjlCCEEVRYbuNHggSPdsNiUdxhPQ",
    authDomain: "jeopardy-76b82.firebaseapp.com",
    projectId: "jeopardy-76b82",
    storageBucket: "jeopardy-76b82.firebasestorage.app",
    messagingSenderId: "253571491875",
    appId: "1:253571491875:web:10fcfa1bb5772570b1a996",
};

export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

// Test scripts run under `firebase emulators:exec`, which sets these variables: talk to the
// local emulators instead of the live project. The browser build never has `process`, except
// `npm run dev:emulators` (VITE_EMULATORS=1), which points the dev site at the same emulators.
const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
const env =
    viteEnv?.VITE_EMULATORS === "1"
        ? { FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" }
        : (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
if (env?.FIRESTORE_EMULATOR_HOST) {
    const [host, port] = env.FIRESTORE_EMULATOR_HOST.split(":");
    connectFirestoreEmulator(db, host, Number(port));
}
if (env?.FIREBASE_AUTH_EMULATOR_HOST) {
    connectAuthEmulator(auth, `http://${env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
}
