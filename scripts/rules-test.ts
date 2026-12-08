// Security matrix of teacher accounts, invitations, ownership and approval (firestore.rules),
// played against the local emulators with fake Google users. Run: npm run test:rules
import { deleteDoc, doc, getDoc, getDocs, query, collection, setDoc, updateDoc, where } from "firebase/firestore";
import { db } from "../src/lib/firebase";
import { createInvite, setTeacherStatus } from "../src/Jeopardy/account/adminService";
import { refreshSession, type Session } from "../src/Jeopardy/account/session";
import { reviewCustomTopic, updateCustomTopicMeta, uploadTopic, uploadTargetId } from "../src/Jeopardy/multiplayer/customTopics";
import { saveCustomGroup } from "../src/Jeopardy/multiplayer/customGroups";
import * as rs from "../src/Jeopardy/multiplayer/roomService";
import type { UploadTopicContent } from "../src/Jeopardy/contentValidation";
import { currentUid, makeAdmin, signInAs, signOutAll } from "./test-auth";

let failures = 0;
function check(ok: boolean, label: string) {
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
    if (!ok) failures++;
}
const denied = (p: Promise<unknown>) =>
    p.then(
        () => false,
        (e) => String((e as { code?: string }).code ?? e).includes("permission-denied")
    );
const allowed = (p: Promise<unknown>) =>
    p.then(
        () => true,
        (e) => {
            console.log(`      ↳ ${String(e)}`);
            return false;
        }
    );

function board(perLevel: number): UploadTopicContent {
    const categories: UploadTopicContent["categories"] = {};
    for (let c = 1; c <= 5; c++) {
        categories[`Cat ${c}`] = Array.from({ length: 5 }, (_, l) =>
            Array.from({ length: perLevel }, (_, i) => ({ question: `Q ${c}-${l}-${i}?`, answer: `A${i}`, wrong: ["W1", "W2", "W3"] }))
        );
    }
    return { id: "", name: "", tagline: "", group: "coding", categories };
}
const meta = (name: string) => ({ name, tagline: "test", group: "coding", isNew: false });

const ADMIN = "admin@test.edu";
const A = "teacher.a@test.edu"; // needs review
const B = "teacher.b@test.edu"; // auto-approve
const STRANGER = "stranger@test.edu";

// ----- Signed out -----------------------------------------------------------------
console.log("\n# Signed out");
check(await rs.createRoom().then(() => false, () => true), "anonymous cannot open a room (no teacher)"); // throws before writing
check(await denied(setDoc(doc(db, "rooms", "ZZZZ"), { code: "ZZZZ", status: "setup", hostUid: "x" })), "anonymous room write refused by the rules");
check(await denied(setDoc(doc(db, "admins", "me"), { note: "x" })), "nobody can write admins/ from the app");
check(await allowed(getDocs(query(collection(db, "custom_topics"), where("status", "==", "approved")))), "anyone can list approved topics");

// ----- Stranger: Google account without invitation ---------------------------------------
console.log("\n# Stranger");
let s: Session = await signInAs("stranger", STRANGER);
check(s.kind === "no-access" && s.reason === "no-invite", "a Google account without invitation gets no access");
const strangerUid = currentUid();
check(
    await denied(setDoc(doc(db, "users", strangerUid), { uid: strangerUid, email: STRANGER, name: "x", autoApprove: true, status: "active", createdAt: 1 })),
    "a stranger cannot create their own teacher account"
);
check(await denied(setDoc(doc(db, "invites", STRANGER), { email: STRANGER, autoApprove: true, status: "pending", invitedBy: strangerUid, createdAt: 1 })), "a stranger cannot invite themselves");
check(await rs.createRoom().then(() => false, () => true), "a stranger cannot open a room");
await signOutAll();

// ----- Admin ------------------------------------------------------------------------
console.log("\n# Admin");
s = await signInAs("admin", ADMIN, "Admin");
check(s.kind === "no-access", "before admins/{uid} exists the admin has no access");
const adminUid = currentUid();
await makeAdmin(adminUid);
await refreshSession();
const { currentAccount } = await import("../src/Jeopardy/account/session");
check(currentAccount()?.isAdmin === true, "admins/{uid} (Console) makes the account an admin, users doc created");
await createInvite(A, false, "needs review");
await createInvite(B, true);
check((await getDoc(doc(db, "invites", A))).data()?.status === "pending", "admin creates invitations");
const adminRoom = await rs.createRoom();
check(adminRoom.length === 4, "admin opens a room");
await signOutAll();

// ----- Teacher A (needs review) ----------------------------------------------------------
console.log("\n# Teacher A");
s = await signInAs("teacher-a", A, "Teacher A");
const aUid = currentUid();
check(s.kind === "ready" && !s.account.autoApprove, "invited teacher A gets an account on first login");
check((await getDoc(doc(db, "invites", A))).data()?.status === "accepted", "the invitation is accepted automatically");
check(await denied(updateDoc(doc(db, "users", aUid), { autoApprove: true })), "a teacher cannot give themselves auto-approve");
check(await denied(updateDoc(doc(db, "invites", B), { status: "accepted", acceptedAt: 1, acceptedUid: aUid })), "a teacher cannot accept someone else's invitation");
check(await denied(getDoc(doc(db, "users", adminUid))), "a teacher cannot read other accounts");

const upA = await uploadTopic({ ...board(2), id: "shared-name" }, meta("Shared name"));
check(upA.status === "pending" && upA.id === "custom-shared-name", "teacher A's upload is pending");
check(
    await denied(updateDoc(doc(db, "custom_topics", upA.id), { status: "approved" })),
    "teacher A cannot approve their own topic"
);
const bigA = await allowed(uploadTopic({ ...board(16), id: "big-board" }, meta("Big board")));
check(bigA, "a 400-question upload fits the rules' read limits");
const roomA = await rs.createRoom();
check(roomA.length === 4, "teacher A opens a room");
check(await denied(rs.deleteRoom(adminRoom)), "teacher A cannot close someone else's room");
const groupA = await saveCustomGroup({ emoji: "🎓", name: "Grupo A" });
check(groupA.status === "pending" && groupA.ownerUid === aUid, "teacher A's category is pending and theirs");
await signOutAll();

// ----- Players (no login) ---------------------------------------------------------------
console.log("\n# Players");
await signInAs("teacher-a", A);
await rs.openRoom(roomA);
await signOutAll();
const player = await allowed(rs.joinRoom(roomA, "Ana"));
check(player, "a player without login joins a room (update stays open)");
check(await denied(updateDoc(doc(db, "rooms", roomA), { hostUid: "hijack" })), "nobody can change a room's host");

// ----- Teacher B (auto-approve) ----------------------------------------------------------
console.log("\n# Teacher B");
s = await signInAs("teacher-b", B, "Teacher B");
check(s.kind === "ready" && s.account.autoApprove, "teacher B gets auto-approve from the invitation");
const visibleToB = (await getDocs(query(collection(db, "custom_topics"), where("status", "==", "approved")))).docs.map((d) => d.id);
check(!visibleToB.includes(upA.id), "teacher A's pending topic is not visible to B");
check(await denied(getDoc(doc(db, "custom_topics", upA.id))), "B cannot read A's pending topic directly");
check(uploadTargetId("Shared name") === "custom-shared-name", "B doesn't see A's hidden id in the cache…");
const upB = await uploadTopic({ ...board(2), id: "shared-name" }, meta("Shared name"));
check(upB.status === "approved" && upB.id !== upA.id, `…and the upload gets its own id (${upB.id}) instead of overwriting A's`);
check(await denied(updateDoc(doc(db, "custom_topics", upA.id), { name: "hacked" })), "B cannot edit A's topic");
check(await denied(deleteDoc(doc(db, "questions", `${upA.id}__cat-1__1-1`))), "B cannot delete A's questions");
check(
    await denied(setDoc(doc(db, "questions", `${upA.id}__cat-1__1-1`), { topic: upA.id, category: "x", level: 1, question: "q", answer: "a", wrong: ["1", "2", "3"], ownerUid: currentUid() })),
    "B cannot overwrite A's question claiming it"
);
check(await denied(setDoc(doc(db, "questions", "java__x__1-1"), { topic: "java", category: "x", level: 1, question: "q", answer: "a", wrong: ["1", "2", "3"], ownerUid: currentUid() })), "the official bank stays locked");
await signOutAll();

// ----- Admin review ---------------------------------------------------------------------
console.log("\n# Review");
await signInAs("admin", ADMIN);
check(await allowed(reviewCustomTopic(upA.id, "approved")), "admin approves A's topic");
await signOutAll();

s = await signInAs("teacher-a", A);
const stillMine = (await getDoc(doc(db, "custom_topics", upA.id))).data();
check(stillMine?.status === "approved", "A sees the approval");
// uploadTopic/updateCustomTopicMeta use the live cache: wait for it to include the topic
await new Promise((r) => setTimeout(r, 500));
const after = await updateCustomTopicMeta(upA.id, meta("Shared name v2"));
check(after === "pending", "A's edit of approved content goes back to pending");
check(await denied(updateDoc(doc(db, "custom_topics", upA.id), { status: "approved" })), "…and A cannot flip it back to approved");
await signOutAll();

await signInAs("admin", ADMIN);
check(await allowed(reviewCustomTopic(upA.id, "rejected", "Faltan tildes")), "admin rejects with a reason");
check(await allowed(setTeacherStatus(aUid, "disabled")), "admin disables teacher A");
await signOutAll();

s = await signInAs("teacher-a", A);
check(s.kind === "no-access" && s.reason === "disabled", "a disabled teacher has no access");
check(await denied(setDoc(doc(db, "custom_topics", "custom-zzz"), { id: "custom-zzz", name: "x", tagline: "", group: "coding", isNew: false, createdAt: 1, ownerUid: aUid, status: "pending" })), "a disabled teacher cannot write content");
check(await allowed(rs.deleteRoom(roomA)), "the host can still close their own room");
await signOutAll();

console.log(failures === 0 ? "\nAll rules checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
