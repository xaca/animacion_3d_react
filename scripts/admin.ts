// firebase-admin for the maintenance scripts (seed, clean): it bypasses firestore.rules, so
// the official bank is seeded without opening the rules. Credentials, one of:
//   - GOOGLE_APPLICATION_CREDENTIALS=/path/outside/the/repo/service-account.json
//     (Firebase Console → Project settings → Service accounts → Generate new private key)
//   - Application Default Credentials: `gcloud auth application-default login`
// Under `firebase emulators:exec` (FIRESTORE_EMULATOR_HOST set) no credentials are needed.
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

export const PROJECT_ID = "jeopardy-76b82";

const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

export const adminApp = initializeApp(emulated ? { projectId: PROJECT_ID } : { projectId: PROJECT_ID, credential: applicationDefault() });
export const adminDb = getFirestore(adminApp);

export function explainCredentials(e: unknown): never {
    console.error(`[admin] ${String(e)}`);
    console.error(
        "[admin] No Google credentials. Set GOOGLE_APPLICATION_CREDENTIALS to a service-account JSON kept OUTSIDE the repo\n" +
            "        (Firebase Console → Project settings → Service accounts → Generate new private key),\n" +
            "        or run: gcloud auth application-default login"
    );
    process.exit(1);
}
