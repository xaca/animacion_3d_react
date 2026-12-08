import { collection, deleteField, doc, getDocs, query, setDoc, updateDoc, where, writeBatch } from "firebase/firestore";
import { useEffect, useMemo, useState } from "react";
import { db } from "../../lib/firebase";
import { isFree, isMine, nextStatus, ownerFields, ownerTag, watchVisible, type ReviewFields } from "../account/ownership";
import { currentAccount } from "../account/session";
import { MAX_GROUP_ID_CHARS, slug } from "../contentValidation";
import { GROUPS, type TopicGroup } from "../topics";

// Teacher-managed top-level categories (`custom_groups/{id}`), merged live with built-in GROUPS.
// Rules restrict writes to `custom-` prefixed ids (≤ 30 chars, matching `isCustomTopic.group`).

export const MAX_GROUP_NAME_CHARS = 30;
export const MAX_GROUP_EMOJI_CHARS = 8;
export const DEFAULT_GROUP_EMOJI = "📁";

export const SUGGESTED_GROUP_EMOJIS = [
    "🎓",
    "📚",
    "🧪",
    "💡",
    "🌎",
    "🏛️",
    "🧠",
    "⚙️",
    "📊",
    "🚀",
    "🎭",
    "🩺",
    "⚖️",
    "💼",
    "🌱",
    "🎮",
    "🎵",
    "🧩",
];

export type CustomGroupDoc = ReviewFields & {
    id: string; // custom-<slug>, <= 30 chars
    emoji: string; // 1..8 chars
    name: string; // 1..30 chars (without emoji)
    createdAt: number;
};

export type MergedTopicGroup = TopicGroup & {
    emoji: string;
    label: string;
    isCustom: boolean;
    status?: ReviewFields["status"];
};

const groupsCol = () => collection(db, "custom_groups");
const topicsCol = () => collection(db, "custom_topics");

// One shared listener for all host screens (the collection is tiny)
let cache: CustomGroupDoc[] = [];
let started = false;
const listeners = new Set<() => void>();

function ensureListening() {
    if (started) return;
    started = true;
    watchVisible<CustomGroupDoc>("custom_groups", (docs) => {
        cache = docs.sort((a, b) => a.createdAt - b.createdAt);
        for (const l of listeners) l();
    });
}

export function useCustomGroups(): CustomGroupDoc[] {
    const [groups, setGroups] = useState(cache);
    useEffect(() => {
        ensureListening();
        const l = () => setGroups(cache);
        listeners.add(l);
        l();
        return () => {
            listeners.delete(l);
        };
    }, []);
    return groups;
}

export function splitGroupName(fullName: string): { emoji: string; label: string } {
    const trimmed = fullName.trim();
    const space = trimmed.indexOf(" ");
    if (space === -1) return { emoji: DEFAULT_GROUP_EMOJI, label: trimmed };
    return { emoji: trimmed.slice(0, space), label: trimmed.slice(space + 1).trim() };
}

export function asTopicGroup(g: CustomGroupDoc): MergedTopicGroup {
    return {
        id: g.id,
        name: `${g.emoji} ${g.name}`,
        emoji: g.emoji,
        label: g.name,
        isCustom: true,
        status: g.status,
    };
}

export function mergeGroups(custom: CustomGroupDoc[]): MergedTopicGroup[] {
    const builtIn: MergedTopicGroup[] = GROUPS.map((g) => {
        const { emoji, label } = splitGroupName(g.name);
        return { ...g, emoji, label, isCustom: false };
    });
    return [...builtIn, ...custom.map(asTopicGroup)];
}

export function useAllGroups(): MergedTopicGroup[] {
    const custom = useCustomGroups();
    return useMemo(() => mergeGroups(custom), [custom]);
}

// Always produces `custom-<slug>` within Firestore's 30-char cap
export function customGroupId(nameOrId: string): string {
    const stripped = nameOrId.trim().replace(/^custom-/i, "");
    const maxSlug = MAX_GROUP_ID_CHARS - "custom-".length; // 23
    const raw = slug(stripped).slice(0, maxSlug).replace(/-+$/, "");
    return `custom-${raw || "grupo"}`;
}

// Finds a built-in or custom group matching a raw JSON `group` value (exact id or custom-<slug>)
export function resolveGroupId(rawGroup: string | undefined, allGroups: TopicGroup[]): string | null {
    const raw = rawGroup?.trim();
    if (!raw) return null;
    const exact = allGroups.find((g) => g.id === raw);
    if (exact) return exact.id;
    const asCustom = customGroupId(raw);
    const matched = allGroups.find((g) => g.id === asCustom);
    return matched ? matched.id : null;
}

// Human-friendly defaults when creating a category directly from an unknown JSON `group` key
export function prettifyGroupLabel(rawGroup: string): string {
    const cleaned = rawGroup
        .trim()
        .replace(/^custom-/i, "")
        .replace(/[-_]+/g, " ")
        .trim();
    if (!cleaned) return "Nueva categoría";
    return cleaned.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, MAX_GROUP_NAME_CHARS);
}

export function guessGroupEmoji(rawGroup: string): string {
    const key = slug(rawGroup);
    if (/univ|upb|campus|colegio|school|clase|class|edu/.test(key)) return "🎓";
    if (/cien|sci|fisic|quim|bio|lab/.test(key)) return "🧪";
    if (/hist|geog|mundo|world|pais|ciudad/.test(key)) return "🌎";
    if (/arte|art|cine|film|teatr/.test(key)) return "🎭";
    if (/med|salud|health|bio/.test(key)) return "🩺";
    if (/derech|law|politic/.test(key)) return "⚖️";
    if (/negoc|busin|econ|finan|market/.test(key)) return "💼";
    if (/mate|math|estad|data/.test(key)) return "📊";
    if (/ing|eng|robot|elec|mec/.test(key)) return "⚙️";
    return "📚";
}

function uniqueCustomGroupId(baseName: string, existingIds: Set<string>): string {
    const base = customGroupId(baseName);
    if (!existingIds.has(base)) return base;
    for (let n = 2; n < 100; n++) {
        const suffix = `-${n}`;
        const trimmed = base.slice(0, MAX_GROUP_ID_CHARS - suffix.length).replace(/-+$/, "");
        const candidate = `${trimmed}${suffix}`;
        if (!existingIds.has(candidate)) return candidate;
    }
    return `custom-${Date.now().toString(36).slice(-10)}`;
}

export type SaveCustomGroupInput = {
    id?: string; // provide when updating an existing custom group (or pinning a custom-* id)
    emoji: string;
    name: string;
    createdAt?: number;
};

export async function saveCustomGroup(input: SaveCustomGroupInput): Promise<CustomGroupDoc> {
    const name = input.name.trim();
    const emoji = input.emoji.trim() || DEFAULT_GROUP_EMOJI;
    if (!name || name.length > MAX_GROUP_NAME_CHARS) {
        throw new Error(`El nombre de la categoría debe tener entre 1 y ${MAX_GROUP_NAME_CHARS} caracteres.`);
    }
    if (emoji.length > MAX_GROUP_EMOJI_CHARS) {
        throw new Error(`El emoji no puede superar ${MAX_GROUP_EMOJI_CHARS} caracteres.`);
    }

    let id = input.id ? customGroupId(input.id) : uniqueCustomGroupId(name, new Set(cache.map((g) => g.id)));
    let existing = cache.find((g) => g.id === id);
    const a = currentAccount();
    // Someone else's category (visible approved one, or hidden pending one): make my own
    if (a && !a.isAdmin && ((existing && !isMine(existing, a)) || (!existing && !(await isFree(doc(groupsCol(), id)))))) {
        id = uniqueCustomGroupId(`${id}-${ownerTag(a)}`, new Set(cache.map((g) => g.id)));
        existing = undefined;
    }
    const now = Date.now();
    const docData: CustomGroupDoc = {
        id,
        emoji,
        name,
        createdAt: input.createdAt ?? existing?.createdAt ?? now,
        ...ownerFields(existing),
        status: nextStatus(existing),
        updatedAt: now,
    };
    await setDoc(doc(groupsCol(), id), docData);
    return docData;
}

// Deletes a custom group and safely reassigns any custom topics referencing it so none are orphaned
export async function deleteCustomGroup(id: string, reassignToGroupId: string = GROUPS[0].id): Promise<{ reassigned: number }> {
    const targetGroup = reassignToGroupId && reassignToGroupId !== id ? reassignToGroupId : GROUPS[0].id;
    const a = currentAccount();
    if (!a) throw new Error("Inicia sesión como docente.");
    // A teacher moves only their own topics (the rules allow nothing else); the admin moves all
    const q = a.isAdmin ? query(topicsCol(), where("group", "==", id)) : query(topicsCol(), where("group", "==", id), where("ownerUid", "==", a.uid));
    const topicsSnap = await getDocs(q);

    const CHUNK = 450;
    const topicDocs = topicsSnap.docs;
    const now = Date.now();
    for (let i = 0; i < topicDocs.length; i += CHUNK) {
        const batch = writeBatch(db);
        topicDocs.slice(i, i + CHUNK).forEach((d) => {
            const t = d.data() as ReviewFields;
            batch.update(d.ref, { group: targetGroup, ...ownerFields(t), status: nextStatus(t), updatedAt: now });
        });
        await batch.commit();
    }

    const delBatch = writeBatch(db);
    delBatch.delete(doc(groupsCol(), id));
    await delBatch.commit();
    return { reassigned: topicDocs.length };
}

// Admin review of a teacher's category
export async function reviewCustomGroup(id: string, decision: "approved" | "rejected", reason = "") {
    const me = currentAccount();
    await updateDoc(doc(groupsCol(), id), {
        status: decision,
        reviewedBy: me?.uid ?? "",
        reviewedAt: Date.now(),
        rejectReason: decision === "rejected" && reason.trim() ? reason.trim().slice(0, 300) : deleteField(),
    });
}
