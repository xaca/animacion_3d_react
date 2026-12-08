import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    LEVELS_PER_CATEGORY,
    MAX_CATEGORY_CHARS,
    MAX_CODE_CHARS,
    MAX_OPTION_CHARS,
    MAX_QUESTION_CHARS,
    MAX_TAGLINE_CHARS,
    MAX_TOPIC_NAME_CHARS,
    MIN_PER_LEVEL,
    analyzeTopicUpload,
    slug,
    smartTrim,
    type UploadQA,
    type UploadTopicContent,
    type ValidationIssue,
} from "../../contentValidation";
import { VALUES } from "../../questions";
import { MAX_GROUP_NAME_CHARS, saveCustomGroup, useAllGroups } from "../customGroups";
import {
    explainFirebaseError,
    loadTopicForEditing,
    updateCustomTopicMeta,
    uploadTopic,
    type CustomTopicDoc,
    type ExplainedFirebaseError,
} from "../customTopics";

type EditableCategory = {
    key: string;
    name: string;
    levels: UploadQA[][];
};

type Props = {
    topic: CustomTopicDoc;
    onClose: () => void;
    onSaved?: (updated: CustomTopicDoc) => void;
};

function makeEmptyQuestion(categoryName: string, levelIndex: number): UploadQA {
    return {
        question: "",
        answer: "",
        wrong: ["", "", ""],
        ...(categoryName && levelIndex < 0 ? { code: "" } : {}),
    };
}

function downloadJson(content: UploadTopicContent, fileBase: string) {
    const blob = new Blob([JSON.stringify(content, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug(fileBase) || "tema"}.json`;
    a.click();
    URL.revokeObjectURL(url);
}

// Lazy-loaded In-App Studio for reviewing, editing, fixing, adding, moving, deleting,
// and exporting questions of any uploaded custom topic.
export default function TopicEditorModal({ topic, onClose, onSaved }: Props) {
    const allGroups = useAllGroups();

    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<ExplainedFirebaseError | null>(null);
    const [saveError, setSaveError] = useState<ExplainedFirebaseError | null>(null);
    const [saving, setSaving] = useState(false);
    const [note, setNote] = useState("");

    // Editable metadata
    const [name, setName] = useState(topic.name);
    const [tagline, setTagline] = useState(topic.tagline);
    const [group, setGroup] = useState(topic.group);
    const [isNew, setIsNew] = useState(topic.isNew);
    const [metaDirty, setMetaDirty] = useState(false);

    // Inline quick-create category mini-bar
    const [addingGroup, setAddingGroup] = useState(false);
    const [newGroupEmoji, setNewGroupEmoji] = useState("🎓");
    const [newGroupName, setNewGroupName] = useState("");
    const [creatingGroup, setCreatingGroup] = useState(false);

    // Editable board structure
    const [categories, setCategories] = useState<EditableCategory[]>([]);
    const [questionsDirty, setQuestionsDirty] = useState(false);

    // Navigation
    const [catIdx, setCatIdx] = useState(0);
    const [levelIdx, setLevelIdx] = useState(0);
    const [errorCursor, setErrorCursor] = useState(0);
    const listRef = useRef<HTMLDivElement>(null);

    const dirty = metaDirty || questionsDirty;
    const safeGroup = allGroups.some((g) => g.id === group) ? group : allGroups[0].id;

    useEffect(() => {
        let cancelled = false;
        loadTopicForEditing(topic.id, topic)
            .then((loaded) => {
                if (cancelled) return;
                const entries = Object.entries(loaded.categories);
                const list: EditableCategory[] = entries.map(([catName, levels], idx) => ({
                    key: `cat-${idx}`,
                    name: catName,
                    levels: Array.from({ length: LEVELS_PER_CATEGORY }, (_, l) =>
                        (levels[l] ?? []).map((q) => ({
                            question: q.question,
                            answer: q.answer,
                            wrong: [q.wrong[0] ?? "", q.wrong[1] ?? "", q.wrong[2] ?? ""],
                            ...(q.code !== undefined ? { code: q.code } : {}),
                        }))
                    ),
                }));
                setCategories(list);
                setCatIdx(0);
                setLevelIdx(0);
                setMetaDirty(false);
                setQuestionsDirty(false);
            })
            .catch((e) => {
                if (cancelled) return;
                console.error("Could not load topic for editing", e);
                setLoadError(explainFirebaseError(e));
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [topic]);

    const requestClose = useCallback(() => {
        if (dirty && !confirm("Tienes cambios sin guardar. ¿Seguro que quieres salir sin guardar?")) return;
        onClose();
    }, [dirty, onClose]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") requestClose();
        };
        addEventListener("keydown", onKey);
        return () => removeEventListener("keydown", onKey);
    }, [requestClose]);

    // Rebuild UploadTopicContent shape for live validation, save, and JSON export
    const builtContent: UploadTopicContent = useMemo(() => {
        const cats: Record<string, UploadQA[][]> = {};
        for (const c of categories) {
            // Preserve duplicate names cleanly during editing so validator can report collisions
            const key = c.name in cats ? `${c.name} ` : c.name;
            cats[key] = c.levels.map((level) =>
                level.map((q) => ({
                    question: q.question,
                    answer: q.answer,
                    wrong: [...q.wrong],
                    ...(q.code && q.code.length > 0 ? { code: q.code } : {}),
                }))
            );
        }
        return {
            id: topic.id,
            name: name.trim(),
            tagline: tagline.trim(),
            group: safeGroup,
            categories: cats,
        };
    }, [categories, topic.id, name, tagline, safeGroup]);

    const totalQuestions = useMemo(
        () => categories.reduce((sum, c) => sum + c.levels.reduce((s, l) => s + l.length, 0), 0),
        [categories]
    );

    const issues: ValidationIssue[] = useMemo(() => {
        if (loading || loadError) return [];
        return analyzeTopicUpload(builtContent, { name, tagline, group: safeGroup }, allGroups);
    }, [loading, loadError, builtContent, name, tagline, safeGroup, allGroups]);

    const errors = useMemo(() => issues.filter((i) => i.severity === "error"), [issues]);
    const nameIssue = errors.find((i) => i.field === "name");
    const taglineIssue = errors.find((i) => i.field === "tagline");

    const activeCat = categories[catIdx];
    const activeQuestions = activeCat?.levels[levelIdx] ?? [];

    function issuesForCategory(catName: string) {
        return errors.filter((i) => i.categoryName === catName);
    }

    function issuesForLevel(catName: string, lIdx: number) {
        return errors.filter((i) => i.categoryName === catName && i.levelIndex === lIdx);
    }

    function issuesForQuestion(catName: string, lIdx: number, qIdx: number) {
        return errors.filter((i) => i.categoryName === catName && i.levelIndex === lIdx && i.questionIndex === qIdx);
    }

    function updateCategoryName(index: number, nextName: string) {
        setCategories((prev) => prev.map((c, i) => (i === index ? { ...c, name: nextName } : c)));
        setQuestionsDirty(true);
        setSaveError(null);
        setNote("");
    }

    function updateQuestion(qIdx: number, updater: (q: UploadQA) => UploadQA) {
        setCategories((prev) =>
            prev.map((c, ci) =>
                ci !== catIdx
                    ? c
                    : {
                          ...c,
                          levels: c.levels.map((lvl, li) => (li !== levelIdx ? lvl : lvl.map((q, qi) => (qi === qIdx ? updater(q) : q)))),
                      }
            )
        );
        setQuestionsDirty(true);
        setSaveError(null);
        setNote("");
    }

    function addQuestion() {
        if (!activeCat) return;
        setCategories((prev) =>
            prev.map((c, ci) =>
                ci !== catIdx
                    ? c
                    : {
                          ...c,
                          levels: c.levels.map((lvl, li) => (li !== levelIdx ? lvl : [...lvl, makeEmptyQuestion(c.name, li)])),
                      }
            )
        );
        setQuestionsDirty(true);
        setSaveError(null);
        setNote("");
        requestAnimationFrame(() => {
            listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
        });
    }

    function deleteQuestion(qIdx: number) {
        const willDropBelowMin = activeQuestions.length - 1 < MIN_PER_LEVEL;
        const msg = willDropBelowMin
            ? `Si eliminas esta pregunta, este nivel quedará con menos de ${MIN_PER_LEVEL} preguntas (tendrás que agregar otra antes de guardar). ¿Eliminar de todas formas?`
            : "¿Eliminar esta pregunta?";
        if (!confirm(msg)) return;
        setCategories((prev) =>
            prev.map((c, ci) =>
                ci !== catIdx
                    ? c
                    : {
                          ...c,
                          levels: c.levels.map((lvl, li) => (li !== levelIdx ? lvl : lvl.filter((_, qi) => qi !== qIdx))),
                      }
            )
        );
        setQuestionsDirty(true);
        setSaveError(null);
        setNote("");
    }

    function moveQuestion(qIdx: number, targetCatIdx: number, targetLevelIdx: number) {
        if (targetCatIdx === catIdx && targetLevelIdx === levelIdx) return;
        const item = activeQuestions[qIdx];
        if (!item) return;
        setCategories((prev) =>
            prev.map((c, ci) => {
                let levels = c.levels;
                if (ci === catIdx) {
                    levels = levels.map((lvl, li) => (li === levelIdx ? lvl.filter((_, qi) => qi !== qIdx) : lvl));
                }
                if (ci === targetCatIdx) {
                    levels = levels.map((lvl, li) => (li === targetLevelIdx ? [...lvl, item] : lvl));
                }
                return { ...c, levels };
            })
        );
        setQuestionsDirty(true);
        setSaveError(null);
        setNote(`↕️ Pregunta movida a "${categories[targetCatIdx]?.name}" · ${VALUES[targetLevelIdx]}`);
    }

    function jumpToNextError() {
        if (errors.length === 0) return;
        const idx = errorCursor % errors.length;
        const issue = errors[idx];
        setErrorCursor(idx + 1);
        if (issue.categoryName !== undefined) {
            const cIdx = categories.findIndex((c) => c.name === issue.categoryName);
            if (cIdx >= 0) setCatIdx(cIdx);
        }
        if (issue.levelIndex !== undefined) {
            setLevelIdx(issue.levelIndex);
        }
        setNote(`⚠️ ${issue.location}: ${issue.message}`);
    }

    async function handleQuickCreateGroup() {
        const clean = newGroupName.trim();
        if (!clean || clean.length > MAX_GROUP_NAME_CHARS || creatingGroup) return;
        setCreatingGroup(true);
        setSaveError(null);
        try {
            const created = await saveCustomGroup({ emoji: newGroupEmoji.trim() || "📁", name: clean });
            setGroup(created.id);
            setMetaDirty(true);
            setAddingGroup(false);
            setNewGroupName("");
            setNote(`✅ Categoría "${created.emoji} ${created.name}" creada`);
        } catch (e) {
            setSaveError(explainFirebaseError(e));
        } finally {
            setCreatingGroup(false);
        }
    }

    async function save() {
        if (saving || errors.length > 0 || !dirty) return;
        setSaving(true);
        setSaveError(null);
        setNote("");
        const cleanMeta = { name: name.trim(), tagline: tagline.trim(), group: safeGroup, isNew };
        try {
            if (questionsDirty) {
                await uploadTopic(builtContent, cleanMeta);
            } else {
                await updateCustomTopicMeta(topic.id, cleanMeta);
            }
            const updated: CustomTopicDoc = { ...topic, ...cleanMeta };
            setMetaDirty(false);
            setQuestionsDirty(false);
            setNote(questionsDirty ? `✅ Guardado (${totalQuestions} preguntas actualizadas)` : "✅ Detalles del tema guardados");
            onSaved?.(updated);
        } catch (e) {
            console.error("Topic save failed", e);
            setSaveError(
                explainFirebaseError(e, {
                    name: cleanMeta.name,
                    tagline: cleanMeta.tagline,
                    group: cleanMeta.group,
                    questionCount: totalQuestions,
                    categories: categories.map((c) => c.name),
                })
            );
        } finally {
            setSaving(false);
        }
    }

    const input = "bg-white text-black rounded-lg px-2.5 py-1.5 w-full text-sm";
    const nameLen = name.trim().length;
    const taglineLen = tagline.trim().length;
    const activeCatNameLen = activeCat?.name.length ?? 0;
    const activeCatNameError = activeCat ? errors.find((i) => i.field === "category" && i.categoryName === activeCat.name) : undefined;

    return (
        <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-3" onClick={requestClose}>
            <div
                className="bg-[#2a3698] text-white w-full max-w-5xl h-[min(48rem,94dvh)] rounded-xl p-4 sm:p-5 text-left shadow-2xl flex flex-col gap-3"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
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
                            onClick={() => downloadJson(builtContent, name || topic.id)}
                            className="bg-white/15 hover:bg-white/25 text-xs sm:text-sm font-semibold px-3 py-1.5 rounded-lg cursor-pointer disabled:opacity-40"
                            title="Descargar copia de respaldo en formato JSON"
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
                    <div className="flex-1 flex items-center justify-center text-lg opacity-80">Cargando preguntas del tema…</div>
                ) : loadError ? (
                    <div className="flex-1 flex flex-col items-center justify-center gap-3">
                        <div className="max-w-lg bg-red-950/80 border border-red-400/70 rounded-xl p-4 text-sm space-y-1.5">
                            <p className="font-bold text-red-200">❌ {loadError.title}</p>
                            <p>{loadError.cause}</p>
                            {loadError.tips.map((t, i) => (
                                <p key={i} className="opacity-85">
                                    💡 {t}
                                </p>
                            ))}
                        </div>
                    </div>
                ) : (
                    <>
                        {/* Metadata bar */}
                        <div className="shrink-0 bg-white/10 rounded-xl p-3 border border-white/15 space-y-2">
                            <div className="grid sm:grid-cols-12 gap-2.5 items-start">
                                <div className="sm:col-span-4 flex flex-col gap-0.5">
                                    <div className="flex justify-between text-xs">
                                        <label htmlFor="ed-name" className="opacity-85">
                                            Nombre
                                        </label>
                                        <span className={`font-mono ${nameLen > MAX_TOPIC_NAME_CHARS ? "text-red-300 font-bold" : "opacity-65"}`}>
                                            {nameLen}/{MAX_TOPIC_NAME_CHARS}
                                        </span>
                                    </div>
                                    <input
                                        id="ed-name"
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

                                <div className="sm:col-span-4 flex flex-col gap-0.5">
                                    <div className="flex justify-between text-xs">
                                        <label htmlFor="ed-tagline" className="opacity-85">
                                            Descripción corta
                                        </label>
                                        <span className={`font-mono ${taglineLen > MAX_TAGLINE_CHARS ? "text-red-300 font-bold" : "opacity-65"}`}>
                                            {taglineLen}/{MAX_TAGLINE_CHARS}
                                        </span>
                                    </div>
                                    <input
                                        id="ed-tagline"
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

                                <div className="sm:col-span-3 flex flex-col gap-0.5">
                                    <div className="flex justify-between text-xs">
                                        <label htmlFor="ed-group" className="opacity-85">
                                            Categoría
                                        </label>
                                        <button
                                            type="button"
                                            onClick={() => setAddingGroup((v) => !v)}
                                            className="underline text-yellow-200 hover:text-white cursor-pointer"
                                        >
                                            {addingGroup ? "Cancelar" : "+ Nueva"}
                                        </button>
                                    </div>
                                    <select
                                        id="ed-group"
                                        className={input}
                                        value={safeGroup}
                                        onChange={(e) => {
                                            setGroup(e.target.value);
                                            setMetaDirty(true);
                                        }}
                                    >
                                        {allGroups.map((g) => (
                                            <option key={g.id} value={g.id}>
                                                {g.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <label className="sm:col-span-1 flex sm:flex-col items-center justify-center gap-1.5 text-xs pt-4 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={isNew}
                                        onChange={(e) => {
                                            setIsNew(e.target.checked);
                                            setMetaDirty(true);
                                        }}
                                        className="w-4 h-4"
                                    />
                                    <span>✨ Nuevo</span>
                                </label>
                            </div>

                            {addingGroup && (
                                <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/10">
                                    <input
                                        className="bg-white text-black rounded-lg px-2 py-1 w-14 text-center text-sm"
                                        value={newGroupEmoji}
                                        maxLength={8}
                                        onChange={(e) => setNewGroupEmoji(e.target.value)}
                                        aria-label="Emoji"
                                    />
                                    <input
                                        className="bg-white text-black rounded-lg px-2.5 py-1 flex-1 min-w-40 text-sm"
                                        value={newGroupName}
                                        maxLength={MAX_GROUP_NAME_CHARS}
                                        onChange={(e) => setNewGroupName(e.target.value)}
                                        placeholder="Nombre de la nueva categoría…"
                                    />
                                    <button
                                        type="button"
                                        disabled={!newGroupName.trim() || creatingGroup}
                                        onClick={handleQuickCreateGroup}
                                        className="bg-yellow-300 text-black font-bold text-xs px-3 py-1.5 rounded-lg cursor-pointer hover:bg-white disabled:opacity-40"
                                    >
                                        {creatingGroup ? "Creando…" : "Crear y usar"}
                                    </button>
                                </div>
                            )}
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

                        {/* Category tabs (5 columns) */}
                        <div className="shrink-0 flex flex-wrap gap-1.5">
                            {categories.map((c, idx) => {
                                const cErrs = issuesForCategory(c.name).length;
                                const cCount = c.levels.reduce((s, l) => s + l.length, 0);
                                const active = idx === catIdx;
                                return (
                                    <button
                                        key={c.key}
                                        type="button"
                                        onClick={() => setCatIdx(idx)}
                                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-bold cursor-pointer border-2 max-w-52 ${
                                            active
                                                ? "bg-yellow-300 text-black border-black"
                                                : "bg-white/10 text-white border-transparent hover:bg-white/20"
                                        }`}
                                    >
                                        <span className="truncate">{c.name || `Cat ${idx + 1}`}</span>
                                        <span className={`text-[11px] px-1.5 rounded-full ${active ? "bg-black/15" : "bg-white/15"}`}>{cCount}</span>
                                        {cErrs > 0 && (
                                            <span className="bg-red-500 text-white text-[10px] px-1.5 rounded-full" title={`${cErrs} error(es)`}>
                                                ⚠️ {cErrs}
                                            </span>
                                        )}
                                    </button>
                                );
                            })}
                        </div>

                        {/* Active category title rename + 5 difficulty level tabs */}
                        {activeCat && (
                            <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 bg-black/20 rounded-xl px-3 py-2">
                                <div className="flex items-center gap-2 flex-1 min-w-52">
                                    <label htmlFor="ed-cat-name" className="text-xs opacity-75 shrink-0">
                                        Columna:
                                    </label>
                                    <input
                                        id="ed-cat-name"
                                        className={`bg-white text-black rounded-md px-2.5 py-1 text-sm font-semibold flex-1 min-w-0 ${
                                            activeCatNameError ? "ring-2 ring-red-400" : ""
                                        }`}
                                        value={activeCat.name}
                                        onChange={(e) => updateCategoryName(catIdx, e.target.value)}
                                    />
                                    <span
                                        className={`text-xs font-mono shrink-0 ${
                                            activeCatNameLen > MAX_CATEGORY_CHARS || activeCatNameLen === 0 ? "text-red-300 font-bold" : "opacity-65"
                                        }`}
                                    >
                                        {activeCatNameLen}/{MAX_CATEGORY_CHARS}
                                    </span>
                                </div>
                                <div className="flex items-center gap-1">
                                    {VALUES.map((pts, li) => {
                                        const lCount = activeCat.levels[li]?.length ?? 0;
                                        const lErrs = issuesForLevel(activeCat.name, li).length;
                                        const active = li === levelIdx;
                                        return (
                                            <button
                                                key={pts}
                                                type="button"
                                                onClick={() => setLevelIdx(li)}
                                                className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer flex items-center gap-1 ${
                                                    active ? "bg-white text-[#2a3698]" : "bg-white/10 hover:bg-white/20 text-white"
                                                }`}
                                            >
                                                <span>{pts}</span>
                                                <span className={`text-[10px] ${lCount < MIN_PER_LEVEL ? "text-red-400 font-bold" : "opacity-70"}`}>
                                                    ({lCount})
                                                </span>
                                                {lErrs > 0 && <span className="text-red-400">⚠️</span>}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {activeCatNameError && (
                            <p className="shrink-0 text-xs bg-red-950/70 border border-red-400/50 rounded-lg px-3 py-1.5 text-red-200">
                                ✕ {activeCatNameError.message} {activeCatNameError.tip ? `💡 ${activeCatNameError.tip}` : ""}
                            </p>
                        )}

                        {/* Questions list for active category + level */}
                        <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1">
                            {activeQuestions.length < MIN_PER_LEVEL && (
                                <p className="bg-amber-950/60 border border-amber-300/50 rounded-lg px-3 py-2 text-xs text-amber-200">
                                    ⚠️ Este nivel tiene {activeQuestions.length} pregunta{activeQuestions.length === 1 ? "" : "s"} y necesita al menos{" "}
                                    {MIN_PER_LEVEL} para poder jugar sin repeticiones.
                                </p>
                            )}

                            {activeQuestions.map((qa, qIdx) => {
                                const qIssues = activeCat ? issuesForQuestion(activeCat.name, levelIdx, qIdx) : [];
                                const hasCode = qa.code !== undefined;
                                return (
                                    <div
                                        key={`${activeCat?.key}-${levelIdx}-${qIdx}`}
                                        className={`rounded-xl p-3 border space-y-2 ${
                                            qIssues.length > 0 ? "bg-red-950/35 border-red-400/60" : "bg-white/10 border-white/15"
                                        }`}
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                            <span className="font-bold text-yellow-200">
                                                Pregunta #{qIdx + 1} · {VALUES[levelIdx]} pts
                                            </span>
                                            <div className="flex flex-wrap items-center gap-1.5">
                                                <label className="flex items-center gap-1 opacity-85">
                                                    <span>↕️</span>
                                                    <select
                                                        aria-label="Mover a categoría"
                                                        className="bg-white/90 text-black rounded px-1.5 py-0.5 text-xs"
                                                        value={catIdx}
                                                        onChange={(e) => moveQuestion(qIdx, Number(e.target.value), levelIdx)}
                                                    >
                                                        {categories.map((c, ci) => (
                                                            <option key={c.key} value={ci}>
                                                                {c.name || `Cat ${ci + 1}`}
                                                            </option>
                                                        ))}
                                                    </select>
                                                    <select
                                                        aria-label="Mover a nivel"
                                                        className="bg-white/90 text-black rounded px-1.5 py-0.5 text-xs"
                                                        value={levelIdx}
                                                        onChange={(e) => moveQuestion(qIdx, catIdx, Number(e.target.value))}
                                                    >
                                                        {VALUES.map((pts, li) => (
                                                            <option key={pts} value={li}>
                                                                Nivel {li + 1} ({pts})
                                                            </option>
                                                        ))}
                                                    </select>
                                                </label>
                                                <button
                                                    type="button"
                                                    onClick={() => deleteQuestion(qIdx)}
                                                    className="bg-red-500/25 hover:bg-red-500 text-red-100 hover:text-white px-2 py-0.5 rounded cursor-pointer"
                                                >
                                                    🗑 Eliminar
                                                </button>
                                            </div>
                                        </div>

                                        {/* Question text */}
                                        <div className="space-y-0.5">
                                            <div className="flex justify-between text-xs opacity-80">
                                                <span>Enunciado</span>
                                                <span className={`font-mono ${qa.question.length > MAX_QUESTION_CHARS ? "text-red-300 font-bold" : ""}`}>
                                                    {qa.question.length}/{MAX_QUESTION_CHARS}
                                                </span>
                                            </div>
                                            <textarea
                                                rows={2}
                                                className="bg-white text-black rounded-lg px-2.5 py-1.5 w-full text-sm"
                                                value={qa.question}
                                                placeholder="Escribe el enunciado de la pregunta…"
                                                onChange={(e) => updateQuestion(qIdx, (cur) => ({ ...cur, question: e.target.value }))}
                                            />
                                        </div>

                                        {/* Optional code snippet */}
                                        {hasCode ? (
                                            <div className="space-y-0.5">
                                                <div className="flex justify-between items-center text-xs opacity-80">
                                                    <span>Código (opcional)</span>
                                                    <span className="flex items-center gap-2">
                                                        <span className={`font-mono ${(qa.code?.length ?? 0) > MAX_CODE_CHARS ? "text-red-300 font-bold" : ""}`}>
                                                            {qa.code?.length ?? 0}/{MAX_CODE_CHARS}
                                                        </span>
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                updateQuestion(qIdx, (cur) => {
                                                                    const next = { ...cur };
                                                                    delete next.code;
                                                                    return next;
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
                                                    className="bg-black/45 text-green-200 border border-white/20 rounded-lg px-2.5 py-1.5 w-full font-mono text-xs"
                                                    value={qa.code ?? ""}
                                                    placeholder="Fragmento de código…"
                                                    onChange={(e) => updateQuestion(qIdx, (cur) => ({ ...cur, code: e.target.value }))}
                                                />
                                            </div>
                                        ) : (
                                            <button
                                                type="button"
                                                onClick={() => updateQuestion(qIdx, (cur) => ({ ...cur, code: "" }))}
                                                className="text-xs underline opacity-75 hover:opacity-100 cursor-pointer"
                                            >
                                                + Agregar bloque de código
                                            </button>
                                        )}

                                        {/* Correct answer + 3 wrong options */}
                                        <div className="grid sm:grid-cols-2 gap-2">
                                            <div className="space-y-0.5">
                                                <div className="flex justify-between text-xs">
                                                    <span className="text-green-300 font-semibold">✓ Respuesta correcta</span>
                                                    <span className={`font-mono ${qa.answer.length > MAX_OPTION_CHARS ? "text-red-300 font-bold" : "opacity-65"}`}>
                                                        {qa.answer.length}/{MAX_OPTION_CHARS}
                                                    </span>
                                                </div>
                                                <input
                                                    className="bg-green-50 text-black border-2 border-green-400 rounded-lg px-2.5 py-1.5 w-full text-sm"
                                                    value={qa.answer}
                                                    placeholder="Respuesta correcta"
                                                    onChange={(e) => updateQuestion(qIdx, (cur) => ({ ...cur, answer: e.target.value }))}
                                                />
                                            </div>

                                            {qa.wrong.map((w, wi) => (
                                                <div key={wi} className="space-y-0.5">
                                                    <div className="flex justify-between text-xs">
                                                        <span className="opacity-80">✕ Incorrecta #{wi + 1}</span>
                                                        <span className={`font-mono ${w.length > MAX_OPTION_CHARS ? "text-red-300 font-bold" : "opacity-65"}`}>
                                                            {w.length}/{MAX_OPTION_CHARS}
                                                        </span>
                                                    </div>
                                                    <input
                                                        className={input}
                                                        value={w}
                                                        placeholder={`Opción incorrecta ${wi + 1}`}
                                                        onChange={(e) =>
                                                            updateQuestion(qIdx, (cur) => {
                                                                const wrong = [...cur.wrong];
                                                                wrong[wi] = e.target.value;
                                                                return { ...cur, wrong };
                                                            })
                                                        }
                                                    />
                                                </div>
                                            ))}
                                        </div>

                                        {/* Live per-question diagnostics */}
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

                            <button
                                type="button"
                                onClick={addQuestion}
                                className="w-full py-2.5 rounded-xl border-2 border-dashed border-white/30 hover:border-yellow-300 hover:bg-white/10 font-bold text-sm cursor-pointer"
                            >
                                ➕ Agregar pregunta a {activeCat?.name || "esta categoría"} ({VALUES[levelIdx]} pts)
                            </button>
                        </div>

                        {/* Footer: status / jump-to-error + save */}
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
                                        ✓ Válido · {totalQuestions} preguntas
                                    </span>
                                )}
                                {note && <span className="text-xs sm:text-sm text-yellow-200 truncate">{note}</span>}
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
