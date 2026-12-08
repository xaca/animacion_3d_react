import { collection, deleteField, doc, getDocs, query, updateDoc, where, writeBatch } from "firebase/firestore";
import { useEffect, useState } from "react";
import { db } from "../../lib/firebase";
import { isFree, isMine, nextStatus, ownerFields, ownerTag, watchVisible, type ReviewFields, type ReviewStatus } from "../account/ownership";
import { currentAccount } from "../account/session";
import {
    LEVELS_PER_CATEGORY,
    MAX_CATEGORY_CHARS,
    MAX_GROUP_ID_CHARS,
    MAX_OPTION_CHARS,
    MAX_QUESTION_CHARS,
    MAX_TAGLINE_CHARS,
    MAX_TOPIC_NAME_CHARS,
    MAX_TOTAL_QUESTIONS,
    slug,
    smartTrim,
    type UploadQA,
    type UploadTopicContent,
} from "../contentValidation";
import type { QuestionDoc } from "../questionService";
import type { TopicInfo } from "../topics";

// Teacher-uploaded topics ("📥 Subir tema (JSON)" in the setup menu). Their questions live
// in the SAME `questions` collection with a `custom-` id/topic prefix — the only ids the
// Firestore rules let the browser write — so loadQuestions/buildBoardFrom need no changes
// and the seeded bank stays locked. The topic cards live in `custom_topics`.

export type CustomTopicDoc = ReviewFields & {
    id: string; // custom-<slug>
    name: string;
    tagline: string;
    group: string; // GROUPS or custom_groups id
    isNew: boolean; // the ✨ badge, toggled from the uploader without any deploy
    createdAt: number;
};

const topicsCol = () => collection(db, "custom_topics");
const questionsCol = () => collection(db, "questions");

// One shared listener feeding every host screen; starts on first use and stays on
// (the collection is tiny). Phones never subscribe: they read the name from the room.
// It sees what the rules let this account see (approved + mine; everything for the admin).
let cache: CustomTopicDoc[] = [];
let started = false;
const listeners = new Set<() => void>();

function ensureListening() {
    if (started) return;
    started = true;
    watchVisible<CustomTopicDoc>("custom_topics", (docs) => {
        cache = docs.sort((a, b) => b.createdAt - a.createdAt);
        for (const l of listeners) l();
    });
}

// Topics anyone may play: approved ones, plus my own pending ones (to test them)
export const isPlayable = (t: CustomTopicDoc) => (t.status ?? "approved") === "approved" || isMine(t);

// Every topic this account sees, newest first (host screens only). Filter with isPlayable for game setup.
export function useCustomTopics(): CustomTopicDoc[] {
    const [topics, setTopics] = useState(cache);
    useEffect(() => {
        ensureListening();
        const l = () => setTopics(cache);
        listeners.add(l);
        l();
        return () => {
            listeners.delete(l);
        };
    }, []);
    return topics;
}

export const asTopicInfo = (t: CustomTopicDoc): TopicInfo => ({ id: t.id, name: t.name, tagline: t.tagline, group: t.group, isNew: t.isNew || undefined });

// Always normalize through slug() even when an incoming JSON already starts with "custom-"
export const customTopicId = (nameOrId: string) => {
    const stripped = nameOrId.trim().replace(/^custom-/i, "");
    const clean = slug(stripped) || "tema";
    return `custom-${clean}`;
};

// The id an upload by this account will use: the plain id, unless another teacher already
// owns a topic with it (then the id gets this teacher's tag, so nobody overwrites anybody)
export function uploadTargetId(nameOrId: string): string {
    const id = customTopicId(nameOrId);
    const a = currentAccount();
    const taken = cache.find((t) => t.id === id);
    if (!a || a.isAdmin || !taken || isMine(taken, a)) return id;
    return customTopicId(`${id}-${ownerTag(a)}`);
}

async function resolveUploadId(nameOrId: string): Promise<string> {
    const id = uploadTargetId(nameOrId);
    const a = currentAccount();
    if (!a || a.isAdmin || cache.some((t) => t.id === id)) return id;
    // Not in my list: free, or hidden by the rules (someone else's pending topic)
    return (await isFree(doc(topicsCol(), id))) ? id : customTopicId(`${id}-${ownerTag(a)}`);
}

export type UploadMeta = { name: string; tagline: string; group: string; isNew: boolean };

export type ExplainedFirebaseError = {
    code: string;
    title: string;
    cause: string;
    tips: string[];
};

export function explainFirebaseError(
    err: unknown,
    payload?: { name?: string; tagline?: string; group?: string; questionCount?: number; categories?: string[] }
): ExplainedFirebaseError {
    const code = typeof err === "object" && err !== null && "code" in err ? String((err as { code?: unknown }).code ?? "unknown") : "unknown";
    const rawMsg = err instanceof Error ? err.message : String(err);

    if (code === "permission-denied") {
        const suspected: string[] = [];
        if (payload?.name && payload.name.length > MAX_TOPIC_NAME_CHARS) {
            suspected.push(`El nombre tiene ${payload.name.length} caracteres (máximo ${MAX_TOPIC_NAME_CHARS}).`);
        }
        if (payload?.tagline && payload.tagline.length > MAX_TAGLINE_CHARS) {
            suspected.push(`La descripción tiene ${payload.tagline.length} caracteres (máximo ${MAX_TAGLINE_CHARS}).`);
        }
        if (payload?.group && payload.group.length > MAX_GROUP_ID_CHARS) {
            suspected.push(`El ID de categoría "${payload.group}" supera ${MAX_GROUP_ID_CHARS} caracteres.`);
        }
        const longCat = payload?.categories?.find((c) => c.length > MAX_CATEGORY_CHARS);
        if (longCat) {
            suspected.push(`La categoría "${longCat.slice(0, 30)}…" supera ${MAX_CATEGORY_CHARS} caracteres.`);
        }

        return {
            code,
            title: "Firestore rechazó la escritura por reglas de seguridad (permission-denied)",
            cause:
                suspected.length > 0
                    ? suspected.join(" ")
                    : "Algún campo no cumple el formato exigido por firestore.rules, o las reglas desplegadas en Firebase están desactualizadas.",
            tips: [
                `Revisa los límites de Firestore: nombre ≤ ${MAX_TOPIC_NAME_CHARS}, descripción ≤ ${MAX_TAGLINE_CHARS}, categoría ≤ ${MAX_CATEGORY_CHARS}, pregunta ≤ ${MAX_QUESTION_CHARS} y opciones ≤ ${MAX_OPTION_CHARS} caracteres.`,
                "Si modificaste reglas recientemente (por ejemplo, categorías personalizadas), despliega las reglas con: npm run deploy:rules",
            ],
        };
    }

    if (code === "unavailable" || code === "deadline-exceeded") {
        return {
            code,
            title: "Sin conexión con Firestore",
            cause: "No se pudo contactar a Firebase a tiempo o el navegador perdió conexión.",
            tips: [
                "Verifica tu conexión a internet o si una red institucional/firewall bloquea firestore.googleapis.com.",
                "Intenta subir nuevamente en unos segundos.",
            ],
        };
    }

    if (code === "resource-exhausted") {
        return {
            code,
            title: "Límite de cuota de Firestore alcanzado",
            cause: "El proyecto superó la cuota diaria de escrituras del plan Spark o el lote fue demasiado grande.",
            tips: [
                payload?.questionCount && payload.questionCount > MAX_TOTAL_QUESTIONS
                    ? `Este tema tiene ${payload.questionCount} preguntas; reduce el total a ${MAX_TOTAL_QUESTIONS} o menos.`
                    : "Revisa el consumo en la consola de Firebase (Firestore → Usage) o intenta de nuevo mañana.",
            ],
        };
    }

    if (code === "invalid-argument" || code === "failed-precondition") {
        return {
            code,
            title: "Datos inválidos para Firestore",
            cause: `Firebase rechazó la estructura del documento o el tamaño del lote (${rawMsg}).`,
            tips: [
                `Verifica que el tema tenga como máximo ${MAX_TOTAL_QUESTIONS} preguntas y no contenga valores undefined o caracteres inválidos.`,
            ],
        };
    }

    if (code === "unauthenticated") {
        return {
            code,
            title: "Sesión requerida",
            cause: "Firestore requiere autenticación para completar esta operación.",
            tips: ["Inicia sesión nuevamente e intenta subir el tema."],
        };
    }

    return {
        code,
        title: `Error al guardar en Firestore (${code})`,
        cause: rawMsg,
        tips: ["Revisa tu conexión y la consola del navegador para ver el detalle técnico."],
    };
}

async function deleteDocsInChunks(refs: ReturnType<typeof doc>[]) {
    const CHUNK = 450;
    for (let i = 0; i < refs.length; i += CHUNK) {
        const batch = writeBatch(db);
        refs.slice(i, i + CHUNK).forEach((ref) => batch.delete(ref));
        await batch.commit();
    }
}

// Uploads (or replaces) one topic: deletes the previous docs of that topic id, then
// writes the questions and the card in a batch. Content must be validated first
// (analyzeTopicUpload / validateTopic) — the rules also reject malformed or non-custom docs.
export async function uploadTopic(content: UploadTopicContent, meta: UploadMeta): Promise<{ id: string; count: number; status: ReviewStatus }> {
    const id = await resolveUploadId(content.id || meta.name);
    const existing = cache.find((t) => t.id === id);
    const owner = ownerFields(existing);
    const status = nextStatus(existing);

    // Old docs out first (their own batch: deletes + writes could pass the 500-op cap)
    const old = await getDocs(query(questionsCol(), where("topic", "==", id)));
    if (old.size > 0) {
        await deleteDocsInChunks(old.docs.map((d) => d.ref));
    }

    const batch = writeBatch(db);
    let count = 0;
    for (const [category, levels] of Object.entries(content.categories)) {
        levels.forEach((qas, level) =>
            qas.forEach((qa, i) => {
                batch.set(doc(questionsCol(), `${id}__${slug(category)}__${level + 1}-${i + 1}`), {
                    topic: id,
                    category,
                    level: level + 1,
                    question: qa.question,
                    answer: qa.answer,
                    wrong: qa.wrong,
                    ...(qa.code ? { code: qa.code } : {}),
                    ownerUid: owner.ownerUid,
                });
                count++;
            })
        );
    }
    const now = Date.now();
    const card: CustomTopicDoc = {
        id,
        name: meta.name,
        tagline: meta.tagline,
        group: meta.group,
        isNew: meta.isNew,
        createdAt: existing?.createdAt ?? now,
        ...owner,
        status,
        updatedAt: now,
    };
    batch.set(doc(topicsCol(), id), card);
    await batch.commit();
    return { id, count, status };
}

// Every edit carries owner + status: a teacher's edit of approved content goes back to review
function editFields(id: string) {
    const existing = cache.find((t) => t.id === id);
    const status = nextStatus(existing);
    return {
        ...ownerFields(existing),
        status,
        updatedAt: Date.now(),
        ...(status !== "rejected" ? { rejectReason: deleteField() } : {}),
    };
}

// Updates only the topic card metadata (no question rewrites)
export async function updateCustomTopicMeta(id: string, meta: UploadMeta): Promise<ReviewStatus> {
    const fields = editFields(id);
    await updateDoc(doc(topicsCol(), id), {
        name: meta.name,
        tagline: meta.tagline,
        group: meta.group,
        isNew: meta.isNew,
        ...fields,
    });
    return fields.status;
}

// The ✨ badge on/off, no deploys involved
export async function setTopicIsNew(id: string, isNew: boolean) {
    await updateDoc(doc(topicsCol(), id), { isNew, ...editFields(id) });
}

// Admin review: approve, or reject with a reason the teacher sees
export async function reviewCustomTopic(id: string, decision: "approved" | "rejected", reason = "") {
    const me = currentAccount();
    await updateDoc(doc(topicsCol(), id), {
        status: decision,
        reviewedBy: me?.uid ?? "",
        reviewedAt: Date.now(),
        rejectReason: decision === "rejected" && reason.trim() ? reason.trim().slice(0, 300) : deleteField(),
    });
}

// Removes the topic card and all its questions
export async function deleteCustomTopic(id: string) {
    const old = await getDocs(query(questionsCol(), where("topic", "==", id)));
    const refs = [...old.docs.map((d) => d.ref), doc(topicsCol(), id)];
    await deleteDocsInChunks(refs);
}

// Loads any topic's questions (custom or built-in) from Firestore into the structured
// UploadTopicContent board shape (categories -> 5 levels -> UploadQA[]) for editing or cloning.
export async function loadTopicForEditing(
    topicId: string,
    meta: { name: string; tagline: string; group: string }
): Promise<UploadTopicContent> {
    const snap = await getDocs(query(questionsCol(), where("topic", "==", topicId)));
    const docs = [...snap.docs].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

    const categories: Record<string, UploadQA[][]> = {};
    for (const d of docs) {
        const q = d.data() as QuestionDoc;
        if (!categories[q.category]) {
            categories[q.category] = Array.from({ length: LEVELS_PER_CATEGORY }, () => []);
        }
        const levelIdx = Math.max(0, Math.min(LEVELS_PER_CATEGORY - 1, (q.level || 1) - 1));
        const qa: UploadQA = {
            question: q.question ?? "",
            answer: q.answer ?? "",
            wrong: Array.isArray(q.wrong) ? [...q.wrong] : ["", "", ""],
            ...(q.code ? { code: q.code } : {}),
        };
        categories[q.category][levelIdx].push(qa);
    }

    return {
        id: topicId,
        name: meta.name,
        tagline: meta.tagline,
        group: meta.group,
        categories,
    };
}

// Clones a read-only built-in topic into a brand-new editable `custom-*` copy.
export async function cloneBuiltInTopicToCustom(source: TopicInfo, existingIds: Set<string>): Promise<CustomTopicDoc> {
    const content = await loadTopicForEditing(source.id, source);
    if (Object.keys(content.categories).length === 0) {
        throw new Error(`No se encontraron preguntas en Firestore para "${source.name}".`);
    }

    let copyName = smartTrim(`${source.name} (Copia)`, MAX_TOPIC_NAME_CHARS);
    let targetId = customTopicId(copyName);
    for (let n = 2; existingIds.has(targetId) && n < 50; n++) {
        copyName = smartTrim(`${source.name} (Copia ${n})`, MAX_TOPIC_NAME_CHARS);
        targetId = customTopicId(copyName);
    }

    const meta: UploadMeta = {
        name: copyName,
        tagline: smartTrim(source.tagline || "", MAX_TAGLINE_CHARS),
        group: source.group,
        isNew: true,
    };

    await uploadTopic({ ...content, id: targetId, name: meta.name, tagline: meta.tagline, group: meta.group }, meta);
    return {
        id: targetId,
        ...meta,
        createdAt: Date.now(),
    };
}
