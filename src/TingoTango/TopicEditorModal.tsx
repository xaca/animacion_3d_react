import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    DEFAULT_CATEGORY,
    MAX_CATEGORY_CHARS,
    MAX_CODE_CHARS,
    MAX_OPTION_CHARS,
    MAX_QUESTION_CHARS,
    MAX_TAGLINE_CHARS,
    MAX_TOPIC_NAME_CHARS,
    MIN_UPLOAD_QUESTIONS,
    analyzeTingoQuestions,
    slug,
    smartTrim,
    type FlatQuestion,
    type UploadTopicContent,
    type ValidationIssue,
} from "./contentValidation";
import {
    explainFirebaseError,
    loadTopicQuestionsForEditing,
    updateCustomTopicMeta,
    uploadTopic,
    type CustomTopicDoc,
    type ExplainedFirebaseError,
} from "./customTopics";

type Props = {
    topic: CustomTopicDoc;
    onClose: () => void;
    onSaved?: (updated: CustomTopicDoc) => void;
};

function downloadJson(topic: { id: string; name: string; tagline: string }, questions: FlatQuestion[]) {
    const payload: UploadTopicContent = {
        id: topic.id,
        name: topic.name.trim(),
        tagline: topic.tagline.trim(),
        questions: questions.map(({ qa }) => ({
            question: qa.question,
            answer: qa.answer,
            wrong: [...qa.wrong],
            ...(qa.code && qa.code.length > 0 ? { code: qa.code } : {}),
        })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug(topic.name || topic.id) || "tema-tingo"}.json`;
    a.click();
    URL.revokeObjectURL(url);
}

// Lazy-loaded flat-list reviewer & editor for uploaded TingoTango custom topics
export default function TopicEditorModal({ topic, onClose, onSaved }: Props) {
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<ExplainedFirebaseError | null>(null);
    const [saveError, setSaveError] = useState<ExplainedFirebaseError | null>(null);
    const [saving, setSaving] = useState(false);
    const [note, setNote] = useState("");

    const [name, setName] = useState(topic.name);
    const [tagline, setTagline] = useState(topic.tagline);
    const [metaDirty, setMetaDirty] = useState(false);

    const [questions, setQuestions] = useState<FlatQuestion[]>([]);
    const [questionsDirty, setQuestionsDirty] = useState(false);
    const [filter, setFilter] = useState("");
    const [errorCursor, setErrorCursor] = useState(0);

    const listRef = useRef<HTMLDivElement>(null);
    const cardRefs = useRef<Record<number, HTMLDivElement | null>>({});

    const dirty = metaDirty || questionsDirty;

    useEffect(() => {
        let cancelled = false;
        loadTopicQuestionsForEditing(topic.id)
            .then((qs) => {
                if (cancelled) return;
                setQuestions(qs);
                setMetaDirty(false);
                setQuestionsDirty(false);
            })
            .catch((e) => {
                if (cancelled) return;
                console.error("Could not load TingoTango topic for editing", e);
                setLoadError(explainFirebaseError(e));
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [topic.id]);

    const requestClose = useCallback(() => {
        if (dirty && !confirm("Tienes cambios sin guardar. ¿Salir sin guardar?")) return;
        onClose();
    }, [dirty, onClose]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") requestClose();
        };
        addEventListener("keydown", onKey);
        return () => removeEventListener("keydown", onKey);
    }, [requestClose]);

    const issues: ValidationIssue[] = useMemo(() => {
        if (loading || loadError) return [];
        return analyzeTingoQuestions(questions, { name, tagline });
    }, [loading, loadError, questions, name, tagline]);

    const errors = useMemo(() => issues.filter((i) => i.severity === "error"), [issues]);
    const nameIssue = errors.find((i) => i.field === "name");
    const taglineIssue = errors.find((i) => i.field === "tagline");

    const indexedQuestions = useMemo(() => {
        const q = filter.trim().toLowerCase();
        return questions
            .map((item, idx) => ({ item, idx }))
            .filter(({ item }) => {
                if (!q) return true;
                return (
                    item.qa.question.toLowerCase().includes(q) ||
                    item.qa.answer.toLowerCase().includes(q) ||
                    item.category.toLowerCase().includes(q) ||
                    item.qa.wrong.some((w) => w.toLowerCase().includes(q))
                );
            });
    }, [questions, filter]);

    function updateItem(idx: number, updater: (item: FlatQuestion) => FlatQuestion) {
        setQuestions((prev) => prev.map((it, i) => (i === idx ? updater(it) : it)));
        setQuestionsDirty(true);
        setSaveError(null);
        setNote("");
    }

    function addQuestion() {
        setFilter("");
        setQuestions((prev) => [
            ...prev,
            {
                category: DEFAULT_CATEGORY,
                level: 1,
                qa: { question: "", answer: "", wrong: ["", "", ""] },
            },
        ]);
        setQuestionsDirty(true);
        setSaveError(null);
        setNote("");
        requestAnimationFrame(() => {
            listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
        });
    }

    function deleteQuestion(idx: number) {
        const belowMin = questions.length - 1 < MIN_UPLOAD_QUESTIONS;
        const msg = belowMin
            ? `Quedarás con menos de ${MIN_UPLOAD_QUESTIONS} preguntas (necesitarás al menos ${MIN_UPLOAD_QUESTIONS} para guardar). ¿Eliminar de todas formas?`
            : "¿Eliminar esta pregunta?";
        if (!confirm(msg)) return;
        setQuestions((prev) => prev.filter((_, i) => i !== idx));
        setQuestionsDirty(true);
        setSaveError(null);
        setNote("");
    }

    function jumpToNextError() {
        if (errors.length === 0) return;
        const idx = errorCursor % errors.length;
        const issue = errors[idx];
        setErrorCursor(idx + 1);
        setFilter("");
        setNote(`⚠️ ${issue.location}: ${issue.message}`);
        if (issue.questionIndex !== undefined) {
            const targetIdx = issue.questionIndex;
            requestAnimationFrame(() => {
                cardRefs.current[targetIdx]?.scrollIntoView({ behavior: "smooth", block: "center" });
            });
        }
    }

    async function save() {
        if (saving || errors.length > 0 || !dirty) return;
        setSaving(true);
        setSaveError(null);
        setNote("");
        const cleanName = name.trim();
        const cleanTagline = tagline.trim();
        try {
            if (questionsDirty) {
                await uploadTopic(questions, { id: topic.id, name: cleanName, tagline: cleanTagline });
            } else {
                await updateCustomTopicMeta(topic.id, { name: cleanName, tagline: cleanTagline });
            }
            const updated: CustomTopicDoc = { ...topic, name: cleanName, tagline: cleanTagline };
            setMetaDirty(false);
            setQuestionsDirty(false);
            setNote(questionsDirty ? `✅ Guardado (${questions.length} preguntas actualizadas)` : "✅ Detalles guardados");
            onSaved?.(updated);
        } catch (e) {
            console.error("Save TingoTango topic failed", e);
            setSaveError(explainFirebaseError(e, { name: cleanName, tagline: cleanTagline, questionCount: questions.length }));
        } finally {
            setSaving(false);
        }
    }

    const input = "bg-white text-slate-900 rounded-lg px-2.5 py-1.5 w-full text-sm";
    const nameLen = name.trim().length;
    const taglineLen = tagline.trim().length;

    return (
        <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-3" onClick={requestClose}>
            <div
                className="bg-slate-800 text-white w-full max-w-4xl h-[min(46rem,94dvh)] rounded-2xl p-4 sm:p-5 text-left shadow-2xl border border-white/10 flex flex-col gap-3"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-white/15 pb-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                        <h2 className="text-xl sm:text-2xl font-bold truncate">✏️ Editar tema</h2>
                        {dirty && (
                            <span className="bg-yellow-300 text-black text-xs font-bold px-2 py-0.5 rounded-full shrink-0">Sin guardar</span>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            disabled={loading || !!loadError}
                            onClick={() => downloadJson({ id: topic.id, name, tagline }, questions)}
                            className="bg-white/15 hover:bg-white/25 text-xs sm:text-sm font-semibold px-3 py-1.5 rounded-lg cursor-pointer disabled:opacity-40"
                        >
                            ⬇ Exportar JSON
                        </button>
                        <button
                            type="button"
                            onClick={requestClose}
                            className="text-2xl opacity-70 hover:opacity-100 cursor-pointer px-1"
                            aria-label="Cerrar editor"
                        >
                            ✕
                        </button>
                    </div>
                </div>

                {loading ? (
                    <div className="flex-1 flex items-center justify-center text-lg opacity-80">Cargando preguntas…</div>
                ) : loadError ? (
                    <div className="flex-1 flex items-center justify-center">
                        <div className="max-w-lg bg-red-950/80 border border-red-400/70 rounded-xl p-4 text-sm space-y-1.5">
                            <p className="font-bold text-red-200">❌ {loadError.title}</p>
                            <p>{loadError.cause}</p>
                        </div>
                    </div>
                ) : (
                    <>
                        {/* Metadata + filter bar */}
                        <div className="shrink-0 bg-white/5 border border-white/10 rounded-xl p-3 grid sm:grid-cols-2 gap-2.5">
                            <div className="flex flex-col gap-0.5">
                                <div className="flex justify-between text-xs">
                                    <label htmlFor="tt-ed-name" className="opacity-85">
                                        Nombre del tema
                                    </label>
                                    <span className={`font-mono ${nameLen > MAX_TOPIC_NAME_CHARS ? "text-red-300 font-bold" : "opacity-65"}`}>
                                        {nameLen}/{MAX_TOPIC_NAME_CHARS}
                                    </span>
                                </div>
                                <input
                                    id="tt-ed-name"
                                    className={`${input} ${nameIssue ? "ring-2 ring-red-400" : ""}`}
                                    value={name}
                                    onChange={(e) => {
                                        setName(e.target.value);
                                        setMetaDirty(true);
                                    }}
                                />
                                {nameIssue && nameLen > MAX_TOPIC_NAME_CHARS && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setName(smartTrim(name, MAX_TOPIC_NAME_CHARS));
                                            setMetaDirty(true);
                                        }}
                                        className="self-start mt-0.5 bg-yellow-300 text-black text-[11px] font-bold px-2 py-0.5 rounded cursor-pointer"
                                    >
                                        ✂️ Recortar a {MAX_TOPIC_NAME_CHARS}
                                    </button>
                                )}
                            </div>

                            <div className="flex flex-col gap-0.5">
                                <div className="flex justify-between text-xs">
                                    <label htmlFor="tt-ed-tagline" className="opacity-85">
                                        Descripción corta
                                    </label>
                                    <span className={`font-mono ${taglineLen > MAX_TAGLINE_CHARS ? "text-red-300 font-bold" : "opacity-65"}`}>
                                        {taglineLen}/{MAX_TAGLINE_CHARS}
                                    </span>
                                </div>
                                <input
                                    id="tt-ed-tagline"
                                    className={`${input} ${taglineIssue ? "ring-2 ring-red-400" : ""}`}
                                    value={tagline}
                                    onChange={(e) => {
                                        setTagline(e.target.value);
                                        setMetaDirty(true);
                                    }}
                                />
                                {taglineIssue && taglineLen > MAX_TAGLINE_CHARS && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setTagline(smartTrim(tagline, MAX_TAGLINE_CHARS));
                                            setMetaDirty(true);
                                        }}
                                        className="self-start mt-0.5 bg-yellow-300 text-black text-[11px] font-bold px-2 py-0.5 rounded cursor-pointer"
                                    >
                                        ✂️ Recortar a {MAX_TAGLINE_CHARS}
                                    </button>
                                )}
                            </div>

                            <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
                                <input
                                    className="bg-black/30 border border-white/15 rounded-lg px-3 py-1.5 text-xs text-white flex-1 min-w-44"
                                    value={filter}
                                    onChange={(e) => setFilter(e.target.value)}
                                    placeholder={`Buscar entre ${questions.length} preguntas…`}
                                />
                                <button
                                    type="button"
                                    onClick={addQuestion}
                                    className="bg-white/15 hover:bg-yellow-300 hover:text-black font-bold text-xs px-3 py-1.5 rounded-lg cursor-pointer shrink-0"
                                >
                                    ➕ Agregar pregunta
                                </button>
                            </div>
                        </div>

                        {saveError && (
                            <div className="shrink-0 bg-red-950/85 border border-red-400/70 rounded-lg px-3 py-2 text-xs space-y-0.5">
                                <div className="flex justify-between gap-2">
                                    <p className="font-bold text-red-200">❌ {saveError.title}</p>
                                    <button type="button" onClick={() => setSaveError(null)} className="cursor-pointer opacity-75 hover:opacity-100">
                                        ✕
                                    </button>
                                </div>
                                <p>{saveError.cause}</p>
                                {saveError.tips.map((t, i) => (
                                    <p key={i} className="opacity-85">
                                        💡 {t}
                                    </p>
                                ))}
                            </div>
                        )}

                        {/* Flat list of questions */}
                        <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1">
                            {questions.length < MIN_UPLOAD_QUESTIONS && (
                                <p className="bg-amber-950/60 border border-amber-300/50 rounded-lg px-3 py-2 text-xs text-amber-200">
                                    ⚠️ Este tema tiene {questions.length} pregunta{questions.length === 1 ? "" : "s"} y necesita al menos{" "}
                                    {MIN_UPLOAD_QUESTIONS}.
                                </p>
                            )}

                            {indexedQuestions.map(({ item, idx }) => {
                                const qIssues = errors.filter((i) => i.questionIndex === idx);
                                const { qa } = item;
                                const hasCode = qa.code !== undefined;
                                return (
                                    <div
                                        key={idx}
                                        ref={(el) => {
                                            cardRefs.current[idx] = el;
                                        }}
                                        className={`rounded-xl p-3 border space-y-2 ${
                                            qIssues.length > 0 ? "bg-red-950/35 border-red-400/60" : "bg-white/5 border-white/10"
                                        }`}
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                            <span className="font-bold text-yellow-300">Pregunta #{idx + 1}</span>
                                            <div className="flex items-center gap-2">
                                                <label className="flex items-center gap-1 opacity-80">
                                                    <span>Etiqueta:</span>
                                                    <input
                                                        className="bg-white/90 text-slate-900 rounded px-2 py-0.5 text-xs w-32"
                                                        value={item.category}
                                                        maxLength={MAX_CATEGORY_CHARS}
                                                        onChange={(e) => updateItem(idx, (cur) => ({ ...cur, category: e.target.value }))}
                                                    />
                                                </label>
                                                <button
                                                    type="button"
                                                    onClick={() => deleteQuestion(idx)}
                                                    className="bg-red-500/25 hover:bg-red-500 text-red-100 hover:text-white px-2 py-0.5 rounded cursor-pointer"
                                                >
                                                    🗑 Eliminar
                                                </button>
                                            </div>
                                        </div>

                                        <div className="space-y-0.5">
                                            <div className="flex justify-between text-xs opacity-75">
                                                <span>Enunciado</span>
                                                <span className={`font-mono ${qa.question.length > MAX_QUESTION_CHARS ? "text-red-300 font-bold" : ""}`}>
                                                    {qa.question.length}/{MAX_QUESTION_CHARS}
                                                </span>
                                            </div>
                                            <textarea
                                                rows={2}
                                                className="bg-white text-slate-900 rounded-lg px-2.5 py-1.5 w-full text-sm"
                                                value={qa.question}
                                                placeholder="Escribe el enunciado…"
                                                onChange={(e) =>
                                                    updateItem(idx, (cur) => ({ ...cur, qa: { ...cur.qa, question: e.target.value } }))
                                                }
                                            />
                                        </div>

                                        {hasCode ? (
                                            <div className="space-y-0.5">
                                                <div className="flex justify-between text-xs opacity-75">
                                                    <span>Código (opcional)</span>
                                                    <span className="flex items-center gap-2">
                                                        <span className={`font-mono ${(qa.code?.length ?? 0) > MAX_CODE_CHARS ? "text-red-300 font-bold" : ""}`}>
                                                            {qa.code?.length ?? 0}/{MAX_CODE_CHARS}
                                                        </span>
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                updateItem(idx, (cur) => {
                                                                    const nextQa = { ...cur.qa };
                                                                    delete nextQa.code;
                                                                    return { ...cur, qa: nextQa };
                                                                })
                                                            }
                                                            className="underline text-red-200 hover:text-white cursor-pointer"
                                                        >
                                                            Quitar código
                                                        </button>
                                                    </span>
                                                </div>
                                                <textarea
                                                    rows={3}
                                                    spellCheck={false}
                                                    className="bg-black/45 text-green-200 border border-white/15 rounded-lg px-2.5 py-1.5 w-full font-mono text-xs"
                                                    value={qa.code ?? ""}
                                                    onChange={(e) =>
                                                        updateItem(idx, (cur) => ({ ...cur, qa: { ...cur.qa, code: e.target.value } }))
                                                    }
                                                />
                                            </div>
                                        ) : (
                                            <button
                                                type="button"
                                                onClick={() => updateItem(idx, (cur) => ({ ...cur, qa: { ...cur.qa, code: "" } }))}
                                                className="text-xs underline opacity-75 hover:opacity-100 cursor-pointer"
                                            >
                                                + Agregar bloque de código
                                            </button>
                                        )}

                                        <div className="grid sm:grid-cols-2 gap-2">
                                            <div className="space-y-0.5">
                                                <div className="flex justify-between text-xs">
                                                    <span className="text-green-300 font-semibold">✓ Respuesta correcta</span>
                                                    <span className={`font-mono ${qa.answer.length > MAX_OPTION_CHARS ? "text-red-300 font-bold" : "opacity-65"}`}>
                                                        {qa.answer.length}/{MAX_OPTION_CHARS}
                                                    </span>
                                                </div>
                                                <input
                                                    className="bg-green-50 text-slate-900 border-2 border-green-400 rounded-lg px-2.5 py-1.5 w-full text-sm"
                                                    value={qa.answer}
                                                    onChange={(e) =>
                                                        updateItem(idx, (cur) => ({ ...cur, qa: { ...cur.qa, answer: e.target.value } }))
                                                    }
                                                />
                                            </div>

                                            {qa.wrong.map((w, wi) => (
                                                <div key={wi} className="space-y-0.5">
                                                    <div className="flex justify-between text-xs">
                                                        <span className="opacity-75">✕ Incorrecta #{wi + 1}</span>
                                                        <span className={`font-mono ${w.length > MAX_OPTION_CHARS ? "text-red-300 font-bold" : "opacity-65"}`}>
                                                            {w.length}/{MAX_OPTION_CHARS}
                                                        </span>
                                                    </div>
                                                    <input
                                                        className={input}
                                                        value={w}
                                                        onChange={(e) =>
                                                            updateItem(idx, (cur) => {
                                                                const wrong = [...cur.qa.wrong];
                                                                wrong[wi] = e.target.value;
                                                                return { ...cur, qa: { ...cur.qa, wrong } };
                                                            })
                                                        }
                                                    />
                                                </div>
                                            ))}
                                        </div>

                                        {qIssues.length > 0 && (
                                            <ul className="space-y-1 pt-1">
                                                {qIssues.map((iss, ii) => (
                                                    <li key={ii} className="bg-red-950/75 border border-red-400/50 rounded-md px-2.5 py-1.5 text-xs">
                                                        <p className="text-red-200 font-semibold">✕ {iss.message}</p>
                                                        {iss.tip && <p className="opacity-85 mt-0.5">💡 {iss.tip}</p>}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                );
                            })}
                        </div>

                        {/* Footer */}
                        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-white/15 pt-2.5">
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                                {errors.length > 0 ? (
                                    <button
                                        type="button"
                                        onClick={jumpToNextError}
                                        className="bg-red-500/85 hover:bg-red-500 text-white font-bold text-xs sm:text-sm px-3 py-1.5 rounded-lg cursor-pointer shrink-0"
                                    >
                                        ⚠️ {errors.length} error{errors.length === 1 ? "" : "es"} — Ir al siguiente →
                                    </button>
                                ) : (
                                    <span className="text-green-300 text-xs sm:text-sm font-bold shrink-0">
                                        ✓ Válido · {questions.length} preguntas
                                    </span>
                                )}
                                {note && <span className="text-xs sm:text-sm text-yellow-300 truncate">{note}</span>}
                            </div>

                            <button
                                type="button"
                                disabled={!dirty || errors.length > 0 || saving}
                                onClick={save}
                                className="bg-yellow-300 text-black font-bold text-base sm:text-lg px-5 py-2 rounded-lg cursor-pointer hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                            >
                                {saving ? "Guardando…" : "💾 Guardar cambios"}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
