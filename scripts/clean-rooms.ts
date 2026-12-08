// Deletes past game rooms (and their debug reports) with firebase-admin; the question bank is
// never touched. Rules allow deleting a room only to its host or an admin, so this runs as
// admin (credentials: scripts/admin.ts). Usage:
//   npm run clean:rooms                   delete every room
//   npm run clean:rooms -- --keep ABCD    keep that room
import { adminDb, explainCredentials } from "./admin";

const keepIdx = process.argv.indexOf("--keep");
const keep = keepIdx !== -1 ? (process.argv[keepIdx + 1] ?? "").toUpperCase() : "";

try {
    const snap = await adminDb.collection("rooms").get();
    const rooms = snap.docs.filter((d) => d.id !== keep);
    if (rooms.length === 0) {
        console.log("No rooms to clean ✨");
    } else {
        for (const r of rooms) {
            const createdAt = r.get("createdAt") as number | undefined;
            const age = createdAt ? `${Math.max(1, Math.round((Date.now() - createdAt) / 86_400_000))} d old` : "no date";
            console.log(`deleting ${r.id} (${age})`);
            await adminDb.recursiveDelete(r.ref); // the room + its debug/ subcollection
        }
        console.log(`Deleted ${rooms.length} room(s)${keep ? `, kept ${keep}` : ""}.`);
    }
} catch (e) {
    explainCredentials(e);
}
