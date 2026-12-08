import { collection, doc, getDocs, onSnapshot, query, updateDoc, where, writeBatch } from "firebase/firestore";
import { useEffect, useState } from "react";
import { db } from "../lib/firebase";
import {
    DEFAULT_CATEGORY,
    MAX_CATEGORY_CHARS,
    MAX_OPTION_CHARS,
    MAX_QUESTION_CHARS,
    MAX_TAGLINE_CHARS,
    MAX_TOPIC_NAME_CHARS,
    MAX_UPLOAD_QUESTIONS,
    slug,
    type FlatQuestion,
} from "./contentValidation";
import type { TopicInfo } from "./types";

// Teacher-uploaded topics ("📥 Subir tema (JSON)" in the setup). Their questions live in
// the SAME `tingo_questions` collection with a `custom-` id/topic prefix — the only ids
// the Firestore rules let the browser write — so the question source needs no changes
// and the seeded bank stays locked. The topic cards live in `tingo_custom_topics`.

export type CustomTopicDoc = {
    id: string; // custom-<slug>
    name: string;
    tagline: string;
    createdAt: number;
};

type StoredTingoQuestion = {
    topic: string;
    category?: string;
    level?: number;
    question: string;
    code?: string;
    answer: string;
    wrong: string[];
};

const topicsCol = () => collection(db, "tingo_custom_topics");
const questionsCol = () => collection(db, "tingo_questions");

// One shared listener feeding every host screen; starts on first use and stays on
// (the collection is tiny). Phones never subscribe: they don't show the topic.
let cache: CustomTopicDoc[] = [];
let started = false;
const listeners = new Set<(topics: CustomTopicDoc[]) => void>();

function ensureListening() {
    if (started) return;
    started = true;
    onSnapshot(
        topicsCol(),
        (snap) => {
            cache = snap.docs.map((d) => d.data() as CustomTopicDoc).sort((a, b) => b.createdAt - a.createdAt);
            for (const l of listeners) l(cache);
        },
        (e) => console.warn("Could not read custom topics", e)
    );
}

// The uploaded topics, newest first; `cb` runs now and on every change
export function subscribeCustomTopics(cb: (topics: CustomTopicDoc[]) => void): () => void {
    ensureListening();
    listeners.add(cb);
    cb(cache);
    return () => {
        listeners.delete(cb);
    };
}

export function useCustomTopics(): CustomTopicDoc[] {
    const [topics, setTopics] = useState(cache);
    useEffect(() => subscribeCustomTopics(setTopics), []);
    return topics;
}

export const asTopicInfo = (t: CustomTopicDoc): TopicInfo => ({ id: t.id, name: t.name, tagline: t.tagline, custom: true });

// Always normalize through slug() even when an incoming JSON already starts with "custom-"
export const customTopicId = (nameOrId: string) => {
    const stripped = nameOrId.trim().replace(/^custom-/i, "");
    const clean = slug(stripped) || "tema";
    return `custom-${clean}`;
};

export type UploadMeta = { id?: string; name: string; tagline: string };

export type ExplainedFirebaseError = {
    code: string;
    title: string;
    cause: string;
    tips: string[];
};

export function explainFirebaseError(
    err: unknown,
    payload?: { name?: string; tagline?: string; questionCount?: number }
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

        return {
            code,
            title: "Firestore rechazó la escritura por reglas de seguridad (permission-denied)",
            cause:
                suspected.length > 0
                    ? suspected.join(" ")
                    : "Algún campo no cumple los límites de firestore.rules, o las reglas desplegadas en Firebase están desactualizadas.",
            tips: [
                `Límites de Firestore: nombre ≤ ${MAX_TOPIC_NAME_CHARS}, descripción ≤ ${MAX_TAGLINE_CHARS}, categoría ≤ ${MAX_CATEGORY_CHARS}, pregunta ≤ ${MAX_QUESTION_CHARS} y opciones ≤ ${MAX_OPTION_CHARS} caracteres.`,
                "Si cambiaste reglas recientemente, despliega con: npm run deploy:rules",
            ],
        };
    }

    if (code === "unavailable" || code === "deadline-exceeded") {
        return {
            code,
            title: "Sin conexión con Firestore",
            cause: "No se pudo contactar a Firebase a tiempo o el navegador perdió conexión.",
            tips: ["Verifica tu conexión a internet e intenta de nuevo en unos segundos."],
        };
    }

    if (code === "resource-exhausted") {
        return {
            code,
            title: "Límite de cuota de Firestore alcanzado",
            cause: "Se superó la cuota diaria de escrituras o el tamaño máximo del lote.",
            tips: [
                payload?.questionCount && payload.questionCount > MAX_UPLOAD_QUESTIONS
                    ? `Este tema tiene ${payload.questionCount} preguntas; reduce el total a ${MAX_UPLOAD_QUESTIONS} o menos.`
                    : "Revisa el consumo en la consola de Firebase.",
            ],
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
// writes the questions and the card in a batch.
export async function uploadTopic(questions: FlatQuestion[], meta: UploadMeta): Promise<{ id: string; count: number }> {
    const id = customTopicId(meta.id || meta.name);

    // Old docs out first (their own batch: deletes + writes could pass the 500-op cap)
    const old = await getDocs(query(questionsCol(), where("topic", "==", id)));
    if (old.size > 0) {
        await deleteDocsInChunks(old.docs.map((d) => d.ref));
    }

    const batch = writeBatch(db);
    questions.forEach(({ category, level, qa }, i) =>
        batch.set(doc(questionsCol(), `${id}__${i + 1}`), {
            topic: id,
            category: category.trim() || DEFAULT_CATEGORY,
            level: Math.max(1, Math.min(5, level || 1)),
            question: qa.question,
            answer: qa.answer,
            wrong: qa.wrong,
            ...(qa.code ? { code: qa.code } : {}),
        })
    );
    const card: CustomTopicDoc = { id, name: meta.name, tagline: meta.tagline, createdAt: Date.now() };
    batch.set(doc(topicsCol(), id), card);
    await batch.commit();
    return { id, count: questions.length };
}

export async function updateCustomTopicMeta(id: string, meta: { name: string; tagline: string }) {
    await updateDoc(doc(topicsCol(), id), {
        name: meta.name,
        tagline: meta.tagline,
    });
}

// Loads a custom TingoTango topic's questions in stable document-id order for in-app editing
export async function loadTopicQuestionsForEditing(topicId: string): Promise<FlatQuestion[]> {
    const snap = await getDocs(query(questionsCol(), where("topic", "==", topicId)));
    const docs = [...snap.docs].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    return docs.map((d) => {
        const q = d.data() as StoredTingoQuestion;
        return {
            category: q.category || DEFAULT_CATEGORY,
            level: Math.max(1, Math.min(5, q.level || 1)),
            qa: {
                question: q.question ?? "",
                answer: q.answer ?? "",
                wrong: Array.isArray(q.wrong) ? [q.wrong[0] ?? "", q.wrong[1] ?? "", q.wrong[2] ?? ""] : ["", "", ""],
                ...(q.code !== undefined ? { code: q.code } : {}),
            },
        };
    });
}

// Removes the topic card and all its questions
export async function deleteCustomTopic(id: string) {
    const old = await getDocs(query(questionsCol(), where("topic", "==", id)));
    const refs = [...old.docs.map((d) => d.ref), doc(topicsCol(), id)];
    await deleteDocsInChunks(refs);
}
