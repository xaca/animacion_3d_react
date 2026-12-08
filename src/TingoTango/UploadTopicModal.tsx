import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
    MAX_TAGLINE_CHARS,
    MAX_TOPIC_NAME_CHARS,
    MAX_UPLOAD_QUESTIONS,
    MIN_UPLOAD_QUESTIONS,
    analyzeTingoMeta,
    analyzeTingoUpload,
    diagnoseJsonError,
    slug,
    smartTrim,
    stripJsonFences,
    type UploadTopicContent,
    type ValidationIssue,
} from "./contentValidation";
import {
    customTopicId,
    deleteCustomTopic,
    explainFirebaseError,
    uploadTopic,
    useCustomTopics,
    type CustomTopicDoc,
    type ExplainedFirebaseError,
} from "./customTopics";
import Tabs from "./Tabs";

const TopicEditorModal = lazy(() => import("./TopicEditorModal"));

// "Variables Java" and "Java Variables" are the same words in another order: same token
// set → almost surely the same topic typed differently (would create a duplicate)
const tokenKey = (name: string) => slug(name).split("-").filter(Boolean).sort().join("|");

type Props = {
    onClose: () => void;
    onDeleted?: (id: string) => void; // the room may be pointing at the deleted topic
};

type Tab = "json" | "detalles" | "subidos";

// Example the "📄 Plantilla" button downloads: a valid list of placeholder questions
// (length-balanced so it passes the validator), ready to edit
function buildTemplate(): UploadTopicContent {
    return {
        name: "Mi Tema Nuevo",
        tagline: "Describe tu tema en una línea",
        questions: Array.from({ length: MIN_UPLOAD_QUESTIONS }, (_, i) => ({
            question: `Edítame: pregunta número ${i + 1}`,
            answer: `Respuesta correcta ${i + 1}`,
            wrong: [`Opción incorrecta A ${i + 1}`, `Opción incorrecta B ${i + 1}`, `Opción incorrecta C ${i + 1}`],
        })),
    };
}

function downloadTemplate() {
    const blob = new Blob([JSON.stringify(buildTemplate(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "plantilla-tingo.json";
    a.click();
    URL.revokeObjectURL(url);
}

function IssueCard({ issue }: { issue: ValidationIssue }) {
    const isError = issue.severity === "error";
    return (
        <li
            className={`rounded-lg px-3 py-2 border text-xs leading-relaxed ${
                isError ? "bg-red-950/60 border-red-400/50" : "bg-amber-950/50 border-amber-300/50"
            }`}
        >
            <div className="flex items-baseline gap-1.5 flex-wrap">
                <span className={`font-bold ${isError ? "text-red-200" : "text-amber-200"}`}>
                    {isError ? "✕" : "⚠️"} {issue.location}:
                </span>
                <span>{issue.message}</span>
            </div>
            {issue.tip && (
                <p className="mt-1 opacity-85">
                    <span className="font-semibold">💡 Consejo:</span> {issue.tip}
                </p>
            )}
        </li>
    );
}

// 📥 Subir tema (JSON) for TingoTango: 1·JSON (live diagnostics + tips) → 2·Detalles
// (char counters + quick-fixes) → 📚 Subidos (edit / delete).
export default function UploadTopicModal({ onClose, onDeleted }: Props) {
    const [tab, setTab] = useState<Tab>("json");
    const [raw, setRaw] = useState("");
    const [name, setName] = useState("");
    const [tagline, setTagline] = useState("");
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState("");
    const [uploadError, setUploadError] = useState<ExplainedFirebaseError | null>(null);
    const [editingTopic, setEditingTopic] = useState<CustomTopicDoc | null>(null);
    const uploaded = useCustomTopics();

    useEffect(() => {
        if (editingTopic) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        addEventListener("keydown", onKey);
        return () => removeEventListener("keydown", onKey);
    }, [onClose, editingTopic]);

    const fencedJson = useMemo(() => stripJsonFences(raw), [raw]);

    // Live validation of whatever is pasted
    const { content, questions, contentIssues } = useMemo(() => {
        if (!raw.trim()) return { content: null, questions: [], contentIssues: [] as ValidationIssue[] };
        try {
            const parsed = JSON.parse(raw) as UploadTopicContent;
            const { questions: qs, issues } = analyzeTingoUpload(parsed);
            const hasErrors = issues.some((i) => i.severity === "error");
            return { content: hasErrors ? null : parsed, questions: qs, contentIssues: issues };
        } catch (e) {
            return { content: null, questions: [], contentIssues: [diagnoseJsonError(raw, e)] };
        }
    }, [raw]);

    const contentErrors = useMemo(() => contentIssues.filter((i) => i.severity === "error"), [contentIssues]);

    // Live metadata validation (1:1 with firestore.rules `isTingoCustomTopic`)
    const metaIssues = useMemo(() => analyzeTingoMeta({ name, tagline }), [name, tagline]);
    const metaErrors = useMemo(() => metaIssues.filter((i) => i.severity === "error"), [metaIssues]);
    const nameIssue = metaErrors.find((i) => i.field === "name");
    const taglineIssue = metaErrors.find((i) => i.field === "tagline");

    // The moment the JSON turns valid, move on to the details (paste → one less click)
    const wasValid = useRef(false);
    useEffect(() => {
        if (content !== null && !wasValid.current && tab === "json") setTab("detalles");
        wasValid.current = content !== null;
    }, [content, tab]);

    function applyJson(text: string) {
        setRaw(text);
        setNote("");
        setUploadError(null);
        try {
            const parsed = JSON.parse(text) as UploadTopicContent;
            if (typeof parsed.name === "string") setName(parsed.name);
            if (typeof parsed.tagline === "string") setTagline(parsed.tagline);
        } catch {
            // diagnoseJsonError reports invalid JSON live
        }
    }

    async function pickFile(file: File | undefined) {
        if (!file) return;
        applyJson(await file.text());
    }

    async function upload() {
        if (!content || metaErrors.length > 0 || busy) return;
        setBusy(true);
        setNote("");
        setUploadError(null);
        const cleanName = name.trim();
        const cleanTagline = tagline.trim();
        try {
            const result = await uploadTopic(questions, { id: content.id, name: cleanName, tagline: cleanTagline });
            setNote(`✅ "${cleanName}" subido con ${result.count} preguntas — ya aparece en los temas`);
            setRaw("");
            setTab("subidos");
        } catch (e) {
            console.error("Upload failed", e);
            setUploadError(explainFirebaseError(e, { name: cleanName, tagline: cleanTagline, questionCount: questions.length }));
        } finally {
            setBusy(false);
        }
    }

    async function remove(id: string, topicName: string) {
        if (!confirm(`¿Borrar "${topicName}" y todas sus preguntas?`)) return;
        try {
            await deleteCustomTopic(id);
            onDeleted?.(id);
            setNote(`✅ "${topicName}" borrado`);
        } catch (e) {
            console.error("Delete failed", e);
            const exp = explainFirebaseError(e);
            setNote(`❌ ${exp.title}: ${exp.cause}`);
        }
    }

    function startOver() {
        setRaw("");
        setName("");
        setTagline("");
        setNote("");
        setUploadError(null);
        setTab("json");
    }

    if (editingTopic) {
        return (
            <Suspense fallback={null}>
                <TopicEditorModal key={editingTopic.id} topic={editingTopic} onClose={() => setEditingTopic(null)} />
            </Suspense>
        );
    }

    const input = "bg-white text-slate-900 rounded-lg px-3 py-2 w-full";
    const ready = content !== null && metaErrors.length === 0;
    const categoryNames = [...new Set(questions.map((q) => q.category))];

    // Same id the upload will use (the JSON's id wins over the typed name, like uploadTopic)
    const targetId = content && name.trim() ? customTopicId(content.id || name.trim()) : null;
    const replaces = targetId !== null ? (uploaded.find((t) => t.id === targetId) ?? null) : null;
    const lookalike =
        targetId !== null && replaces === null && name.trim()
            ? (uploaded.find((t) => t.id !== targetId && tokenKey(t.name) === tokenKey(name)) ?? null)
            : null;

    const nameLen = name.trim().length;
    const taglineLen = tagline.trim().length;

    return (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
            <div
                className="bg-slate-800 text-white w-full max-w-3xl h-[min(42rem,92dvh)] rounded-2xl p-5 text-left shadow-2xl border border-white/10 flex flex-col gap-3"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="shrink-0 flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-2xl font-bold">📥 Subir tema</h2>
                    <Tabs
                        label="Pasos para subir un tema"
                        items={[
                            { value: "json" as const, label: content !== null ? "✓ JSON" : "1 · JSON" },
                            { value: "detalles" as const, label: "2 · Detalles", disabled: content === null },
                            { value: "subidos" as const, label: `📚 Subidos (${uploaded.length})` },
                        ]}
                        value={tab}
                        onChange={(t) => {
                            setTab(t);
                            setUploadError(null);
                        }}
                    />
                    <button type="button" onClick={onClose} className="text-2xl opacity-70 hover:opacity-100 cursor-pointer" aria-label="Cerrar">
                        ✕
                    </button>
                </div>

                <div className="flex-1 min-h-0 flex flex-col gap-3">
                    {tab === "json" && (
                        <>
                            <div className="shrink-0 flex flex-wrap items-center gap-3">
                                <label className="bg-white text-slate-900 font-bold px-3 py-1.5 rounded-lg cursor-pointer hover:bg-yellow-300">
                                    📂 Elegir archivo…
                                    <input type="file" accept=".json,application/json" className="hidden" onChange={(e) => pickFile(e.target.files?.[0])} />
                                </label>
                                <span className="opacity-70 text-sm">o pega el JSON abajo</span>
                                <button type="button" className="ml-auto underline opacity-80 hover:opacity-100 cursor-pointer text-sm" onClick={downloadTemplate}>
                                    📄 Descargar plantilla
                                </button>
                            </div>
                            <textarea
                                value={raw}
                                onChange={(e) => applyJson(e.target.value)}
                                placeholder={`{ "name": "Mi Tema", "questions": [ … ] }\n\nCada pregunta: { "question", "answer", "wrong": [3 incorrectas], "code"? }\nEntre ${MIN_UPLOAD_QUESTIONS} y ${MAX_UPLOAD_QUESTIONS} preguntas. También sirve un JSON de Jeopardy (con "categories").`}
                                spellCheck={false}
                                className={`min-h-0 w-full bg-black/30 border rounded-lg p-3 font-mono text-xs text-white ${
                                    raw.trim() && contentErrors.length > 0 ? "flex-[1] border-red-400/60" : "flex-1 border-white/20"
                                }`}
                            />
                            {raw.trim() && contentIssues.length > 0 && (
                                <div className="flex-[1] min-h-0 overflow-y-auto bg-black/25 border border-white/15 rounded-lg p-3 text-sm space-y-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <p className="font-bold text-red-300">
                                            {contentErrors.length} error{contentErrors.length === 1 ? "" : "es"} por corregir:
                                        </p>
                                        {fencedJson !== null && (
                                            <button
                                                type="button"
                                                onClick={() => applyJson(fencedJson)}
                                                className="bg-yellow-300 text-black font-bold text-xs px-2.5 py-1 rounded-md cursor-pointer hover:bg-white"
                                            >
                                                ✨ Quitar marcas ```json
                                            </button>
                                        )}
                                    </div>
                                    <ul className="space-y-1.5">
                                        {contentIssues.map((issue, i) => (
                                            <IssueCard key={i} issue={issue} />
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </>
                    )}

                    {tab === "detalles" && content && (
                        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-3 pr-1">
                            <p className="text-green-300 font-bold">
                                ✓ JSON válido: {questions.length} preguntas
                                {categoryNames.length > 1 && ` · ${categoryNames.length} categorías (en Tingo se mezclan todas)`}
                            </p>
                            {replaces && (
                                <p className="bg-yellow-300 text-black font-bold rounded-lg px-3 py-2 text-sm">
                                    ⚠️ Ya existe <b>{replaces.name}</b>: al subir se <u>reemplazará</u> con estas {questions.length} preguntas (no se duplica).
                                </p>
                            )}
                            {lookalike && (
                                <p className="bg-orange-500/90 text-black font-bold rounded-lg px-3 py-2 text-sm">
                                    🤔 Ya tienes <b>{lookalike.name}</b>, muy parecido. Con este nombre se creará un tema <u>NUEVO</u> (quedarían los dos).{" "}
                                    <button type="button" className="underline cursor-pointer" onClick={() => setName(lookalike.name)}>
                                        Usar &quot;{lookalike.name}&quot; y reemplazarlo
                                    </button>
                                </p>
                            )}
                            {uploadError && (
                                <div className="bg-red-950/85 border border-red-400/70 rounded-lg px-3 py-2.5 text-xs space-y-1">
                                    <div className="flex items-start justify-between gap-2">
                                        <p className="font-bold text-red-200 text-sm">❌ {uploadError.title}</p>
                                        <button type="button" onClick={() => setUploadError(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
                                            ✕
                                        </button>
                                    </div>
                                    <p>{uploadError.cause}</p>
                                    {uploadError.tips.length > 0 && (
                                        <ul className="list-disc ml-4 space-y-0.5 opacity-90">
                                            {uploadError.tips.map((t, i) => (
                                                <li key={i}>💡 {t}</li>
                                            ))}
                                        </ul>
                                    )}
                                    <p className="opacity-60 font-mono text-[11px]">Código: {uploadError.code}</p>
                                </div>
                            )}

                            <div className="grid sm:grid-cols-2 gap-3 content-start">
                                <div className="flex flex-col gap-1 text-sm">
                                    <div className="flex items-baseline justify-between gap-2">
                                        <label htmlFor="tt-upload-name">Nombre del tema (la tarjeta)</label>
                                        <span
                                            className={`text-xs font-mono ${
                                                nameLen > MAX_TOPIC_NAME_CHARS ? "text-red-300 font-bold" : nameLen === 0 ? "text-amber-200" : "opacity-70"
                                            }`}
                                        >
                                            {nameLen}/{MAX_TOPIC_NAME_CHARS}
                                        </span>
                                    </div>
                                    <input
                                        id="tt-upload-name"
                                        className={`${input} ${nameIssue ? "ring-2 ring-red-400" : ""}`}
                                        value={name}
                                        onChange={(e) => {
                                            setName(e.target.value);
                                            setUploadError(null);
                                        }}
                                        placeholder="Mi Tema"
                                        autoFocus
                                    />
                                    {nameIssue && (
                                        <div className="bg-red-950/60 border border-red-400/50 rounded-md px-2.5 py-1.5 text-xs space-y-1">
                                            <p className="text-red-200 font-semibold">{nameIssue.message}</p>
                                            {nameLen > MAX_TOPIC_NAME_CHARS && (
                                                <button
                                                    type="button"
                                                    onClick={() => setName(smartTrim(name, MAX_TOPIC_NAME_CHARS))}
                                                    className="bg-yellow-300 text-black font-bold px-2 py-0.5 rounded cursor-pointer hover:bg-white"
                                                >
                                                    ✂️ Recortar a {MAX_TOPIC_NAME_CHARS} caracteres
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>

                                <div className="flex flex-col gap-1 text-sm">
                                    <div className="flex items-baseline justify-between gap-2">
                                        <label htmlFor="tt-upload-tagline">Descripción corta</label>
                                        <span className={`text-xs font-mono ${taglineLen > MAX_TAGLINE_CHARS ? "text-red-300 font-bold" : "opacity-70"}`}>
                                            {taglineLen}/{MAX_TAGLINE_CHARS}
                                        </span>
                                    </div>
                                    <input
                                        id="tt-upload-tagline"
                                        className={`${input} ${taglineIssue ? "ring-2 ring-red-400" : ""}`}
                                        value={tagline}
                                        onChange={(e) => {
                                            setTagline(e.target.value);
                                            setUploadError(null);
                                        }}
                                        placeholder="De qué va el tema"
                                    />
                                    {taglineIssue && (
                                        <div className="bg-red-950/60 border border-red-400/50 rounded-md px-2.5 py-1.5 text-xs space-y-1">
                                            <p className="text-red-200 font-semibold">{taglineIssue.message}</p>
                                            {taglineIssue.tip && <p className="opacity-85">💡 {taglineIssue.tip}</p>}
                                            {taglineLen > MAX_TAGLINE_CHARS && (
                                                <button
                                                    type="button"
                                                    onClick={() => setTagline(smartTrim(tagline, MAX_TAGLINE_CHARS))}
                                                    className="bg-yellow-300 text-black font-bold px-2 py-0.5 rounded cursor-pointer hover:bg-white"
                                                >
                                                    ✂️ Recortar a {MAX_TAGLINE_CHARS} caracteres
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {tab === "subidos" &&
                        (uploaded.length === 0 ? (
                            <p className="opacity-70">Todavía no has subido temas. Empieza en la pestaña 1 · JSON.</p>
                        ) : (
                            <ul className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-1">
                                {uploaded.map((t) => (
                                    <li key={t.id} className="flex items-center justify-between gap-3 bg-white/10 rounded-lg px-3 py-2 text-sm">
                                        <span className="min-w-0">
                                            <b>{t.name}</b>
                                            {t.tagline && <span className="block text-xs opacity-60 truncate">{t.tagline}</span>}
                                        </span>
                                        <span className="flex items-center gap-2 shrink-0">
                                            <button
                                                type="button"
                                                onClick={() => setEditingTopic(t)}
                                                className="bg-white/15 hover:bg-yellow-300 hover:text-black font-semibold px-2.5 py-0.5 rounded-md text-xs cursor-pointer"
                                            >
                                                ✏️ Editar
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => remove(t.id, t.name)}
                                                className="opacity-70 hover:opacity-100 cursor-pointer"
                                                aria-label={`Borrar ${t.name}`}
                                            >
                                                🗑
                                            </button>
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ))}
                </div>

                {/* One contextual main action per tab, always visible */}
                <div className="shrink-0 flex items-center justify-between gap-3 border-t border-white/15 pt-3">
                    <p className="text-sm text-yellow-300 min-h-5 flex-1 truncate">{note}</p>
                    {tab === "json" && (
                        <button
                            type="button"
                            disabled={content === null}
                            onClick={() => setTab("detalles")}
                            className="bg-white text-slate-900 font-bold text-xl px-6 py-2 rounded-lg cursor-pointer hover:bg-yellow-300 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            Continuar →
                        </button>
                    )}
                    {tab === "detalles" && (
                        <button
                            type="button"
                            disabled={!ready || busy}
                            onClick={upload}
                            className="bg-yellow-300 text-black font-bold text-xl px-6 py-2 rounded-lg cursor-pointer hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            {busy ? "Subiendo…" : replaces ? "🔁 Reemplazar tema" : "⬆ Subir tema"}
                        </button>
                    )}
                    {tab === "subidos" && (
                        <button
                            type="button"
                            onClick={startOver}
                            className="bg-white text-slate-900 font-bold text-xl px-6 py-2 rounded-lg cursor-pointer hover:bg-yellow-300"
                        >
                            ➕ Subir otro tema
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
