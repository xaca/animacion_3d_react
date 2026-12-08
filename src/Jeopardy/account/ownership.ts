import { collection, getDoc, onSnapshot, query, where, type DocumentReference, type Query, type Unsubscribe } from "firebase/firestore";
import { db } from "../../lib/firebase";
import { slug } from "../contentValidation";
import { currentAccount, getSession, subscribeSession, type Account } from "./session";

// Ownership + approval shared by custom topics and custom groups (see firestore.rules):
// approved docs are global; pending/rejected ones are visible to their owner and the admin.

export type ReviewStatus = "pending" | "approved" | "rejected";

export type ReviewFields = {
    ownerUid?: string; // missing only on content uploaded before accounts (adopt it from the admin panel)
    ownerName?: string;
    status?: ReviewStatus;
    reviewedBy?: string;
    reviewedAt?: number;
    rejectReason?: string;
    updatedAt?: number;
};

export const isMine = (d: ReviewFields, a: Account | null = currentAccount()) => !!a && d.ownerUid === a.uid;
export const canEdit = (d: ReviewFields, a: Account | null = currentAccount()) => !!a && (a.isAdmin || isMine(d, a));

// Status a write must carry. Teachers: approved only with autoApprove (an edit of approved
// content goes back to review). The admin editing someone else's doc keeps its status.
export function nextStatus(existing: ReviewFields | undefined, a: Account | null = currentAccount()): ReviewStatus {
    if (!a) return "pending";
    if (a.isAdmin) return existing && existing.ownerUid && existing.ownerUid !== a.uid ? (existing.status ?? "approved") : "approved";
    return a.autoApprove ? "approved" : "pending";
}

// Owner fields for a write: ownership never moves (the admin edits in place)
export function ownerFields(existing: ReviewFields | undefined, a: Account | null = currentAccount()) {
    if (!a) throw new Error("Inicia sesión como docente para guardar contenido.");
    return {
        ownerUid: existing?.ownerUid ?? a.uid,
        ownerName: existing?.ownerName ?? a.name,
    };
}

// Short owner tag for ids, so two teachers can upload a topic with the same name
export const ownerTag = (a: Account) => slug(a.uid.slice(0, 6)) || "t";

// True when `ref` is free to create: missing and readable. A doc hidden by the rules
// (someone else's pending topic) reads as permission-denied → not free.
export async function isFree(ref: DocumentReference): Promise<boolean> {
    try {
        return !(await getDoc(ref)).exists();
    } catch {
        return false;
    }
}

// Live list of the docs this session may see: everything for the admin, approved + mine for
// a teacher, approved only when signed out. Restarts whenever the account changes.
export function watchVisible<T extends { id: string }>(colName: string, onDocs: (docs: T[]) => void): Unsubscribe {
    let unsubs: Unsubscribe[] = [];
    let key = "";
    const parts = new Map<string, T[]>();

    const emit = () => {
        const byId = new Map<string, T>();
        for (const list of parts.values()) for (const d of list) byId.set(d.id, d);
        onDocs([...byId.values()]);
    };

    const start = () => {
        const s = getSession();
        const a = s.kind === "ready" ? s.account : null;
        const nextKey = a ? `${a.uid}:${a.isAdmin}` : s.kind;
        if (nextKey === key) return;
        key = nextKey;
        unsubs.forEach((u) => u());
        unsubs = [];
        parts.clear();
        if (s.kind === "loading") return;
        const col = collection(db, colName);
        const queries: Record<string, Query> = a?.isAdmin
            ? { all: col }
            : a
              ? { approved: query(col, where("status", "==", "approved")), mine: query(col, where("ownerUid", "==", a.uid)) }
              : { approved: query(col, where("status", "==", "approved")) };
        for (const [name, q] of Object.entries(queries)) {
            unsubs.push(
                onSnapshot(
                    q,
                    (snap) => {
                        parts.set(name, snap.docs.map((d) => d.data() as T));
                        emit();
                    },
                    (e) => console.warn(`Could not read ${colName} (${name})`, e)
                )
            );
        }
        emit();
    };

    start();
    const stopSession = subscribeSession(start);
    return () => {
        stopSession();
        unsubs.forEach((u) => u());
    };
}
