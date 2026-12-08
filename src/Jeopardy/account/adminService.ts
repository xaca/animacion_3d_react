import { collection, deleteDoc, doc, getDocs, onSnapshot, query, setDoc, updateDoc, where, writeBatch, type Unsubscribe } from "firebase/firestore";
import { db } from "../../lib/firebase";
import type { Room } from "../multiplayer/roomService";
import { currentAccount, normalizeEmail, type InviteDoc, type UserDoc } from "./session";

// Admin-only reads and writes (the rules refuse them to everyone else)

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isValidEmail = (email: string) => EMAIL_RE.test(normalizeEmail(email));

export function watchInvites(onChange: (invites: InviteDoc[]) => void, onError?: (e: unknown) => void): Unsubscribe {
    return onSnapshot(
        collection(db, "invites"),
        (snap) => onChange(snap.docs.map((d) => d.data() as InviteDoc).sort((a, b) => b.createdAt - a.createdAt)),
        (e) => onError?.(e)
    );
}

export function watchTeachers(onChange: (users: UserDoc[]) => void, onError?: (e: unknown) => void): Unsubscribe {
    return onSnapshot(
        collection(db, "users"),
        (snap) => onChange(snap.docs.map((d) => d.data() as UserDoc).sort((a, b) => a.name.localeCompare(b.name))),
        (e) => onError?.(e)
    );
}

export async function createInvite(email: string, autoApprove: boolean, note = ""): Promise<InviteDoc> {
    const me = currentAccount();
    if (!me?.isAdmin) throw new Error("Solo el administrador puede invitar docentes.");
    const clean = normalizeEmail(email);
    if (!isValidEmail(clean)) throw new Error(`"${email}" no parece un correo válido.`);
    const invite: InviteDoc = {
        email: clean,
        autoApprove,
        status: "pending",
        invitedBy: me.uid,
        invitedByName: me.name,
        ...(note.trim() ? { note: note.trim().slice(0, 200) } : {}),
        createdAt: Date.now(),
    };
    await setDoc(doc(db, "invites", clean), invite);
    return invite;
}

export async function revokeInvite(email: string) {
    await updateDoc(doc(db, "invites", email), { status: "revoked" });
}

// Back to pending (a revoked one, or to invite again someone whose account was deleted)
export async function reopenInvite(email: string) {
    await updateDoc(doc(db, "invites", email), { status: "pending" });
}

export async function deleteInvite(email: string) {
    await deleteDoc(doc(db, "invites", email));
}

export async function setTeacherAutoApprove(uid: string, autoApprove: boolean) {
    await updateDoc(doc(db, "users", uid), { autoApprove });
}

export async function setTeacherStatus(uid: string, status: "active" | "disabled") {
    await updateDoc(doc(db, "users", uid), { status });
}

// ----- Invitation message (sent by the admin through WhatsApp / Gmail / mail app) -----

export const APP_NAME = "Quizzing with Friends";

export function inviteLink(email: string, origin = location.origin) {
    return `${origin}/invite?email=${encodeURIComponent(email)}`;
}

export function defaultInviteMessage(invite: Pick<InviteDoc, "email" | "invitedByName">, link: string): { subject: string; body: string } {
    const from = invite.invitedByName ? ` ${invite.invitedByName}` : "";
    return {
        subject: `Invitación como docente · ${APP_NAME}`,
        body: [
            `¡Hola! 👋`,
            ``,
            `${from ? `${from.trim()} te invita` : "Te invitamos"} a ${APP_NAME}, el juego de preguntas para la clase, como docente.`,
            ``,
            `1. Abre este enlace: ${link}`,
            `2. Inicia sesión con tu cuenta de Google: ${invite.email}`,
            `3. ¡Listo! Ya puedes crear salas y subir tus propios temas y preguntas.`,
            ``,
            `Importante: usa exactamente ese correo de Google; con otro correo no tendrás acceso.`,
        ].join("\n"),
    };
}

export const whatsappUrl = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;

export const gmailUrl = (to: string, subject: string, body: string) =>
    `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

export const mailtoUrl = (to: string, subject: string, body: string) =>
    `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

// ----- Live rooms ---------------------------------------------------------------

export function watchRooms(onChange: (rooms: Room[]) => void, onError?: (e: unknown) => void): Unsubscribe {
    return onSnapshot(
        collection(db, "rooms"),
        (snap) => onChange(snap.docs.map((d) => d.data() as Room).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))),
        (e) => onError?.(e)
    );
}

// ----- Content from before accounts ------------------------------------------------

export type LegacyReport = { topics: number; groups: number; questions: number };

async function commitInChunks(ops: ((b: ReturnType<typeof writeBatch>) => void)[]) {
    for (let i = 0; i < ops.length; i += 400) {
        const batch = writeBatch(db);
        ops.slice(i, i + 400).forEach((op) => op(batch));
        await batch.commit();
    }
}

// Custom topics, categories and questions uploaded before teacher accounts have no owner
// and no status: they become the admin's, approved. Safe to run again (skips owned docs).
export async function adoptLegacyContent(dryRun = false): Promise<LegacyReport> {
    const me = currentAccount();
    if (!me?.isAdmin) throw new Error("Solo el administrador puede adoptar contenido.");
    const now = Date.now();
    const owner = { ownerUid: me.uid, ownerName: me.name };

    const topics = (await getDocs(collection(db, "custom_topics"))).docs.filter((d) => !d.data().ownerUid || !d.data().status);
    const groups = (await getDocs(collection(db, "custom_groups"))).docs.filter((d) => !d.data().ownerUid || !d.data().status);
    const questions = (
        await getDocs(query(collection(db, "questions"), where("topic", ">=", "custom-"), where("topic", "<", "custom.")))
    ).docs.filter((d) => !d.data().ownerUid);

    if (!dryRun) {
        await commitInChunks([
            ...groups.map((d) => (b: ReturnType<typeof writeBatch>) => b.update(d.ref, { ...owner, status: "approved", updatedAt: now })),
            ...topics.map((d) => (b: ReturnType<typeof writeBatch>) => b.update(d.ref, { ...owner, status: "approved", updatedAt: now })),
            ...questions.map((d) => (b: ReturnType<typeof writeBatch>) => b.update(d.ref, { ownerUid: me.uid })),
        ]);
    }
    return { topics: topics.length, groups: groups.length, questions: questions.length };
}
