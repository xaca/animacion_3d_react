import { useEffect, useMemo, useRef, useState } from "react";
import {
    MAX_TAGLINE_CHARS,
    MAX_TOPIC_NAME_CHARS,
    analyzeTopicContent,
    analyzeTopicMeta,
    diagnoseJsonError,
    slug,
    smartTrim,
    stripJsonFences,
    type UploadTopicContent,
    type ValidationIssue,
} from "../../contentValidation";
import { GROUPS, TOPICS, type TopicInfo } from "../../topics";
import {
    DEFAULT_GROUP_EMOJI,
    MAX_GROUP_EMOJI_CHARS,
    MAX_GROUP_NAME_CHARS,
    SUGGESTED_GROUP_EMOJIS,
    customGroupId,
    deleteCustomGroup,
    guessGroupEmoji,
    prettifyGroupLabel,
    resolveGroupId,
    saveCustomGroup,
    useAllGroups,
    useCustomGroups,
    type CustomGroupDoc,
} from "../customGroups";
import {
    cloneBuiltInTopicToCustom,
    deleteCustomTopic,
    explainFirebaseError,
    setTopicIsNew,
    uploadTargetId,
    uploadTopic,
    useCustomTopics,
    type CustomTopicDoc,
    type ExplainedFirebaseError,
} from "../customTopics";
import Tabs from "../Tabs";
import { canEdit, isMine } from "../../account/ownership";
import { useAccount } from "../../account/session";
import StatusBadge from "../../account/StatusBadge";

// "Variables C#" and "C# Variables" are the same words in another order: same token set
// → almost surely the same topic typed differently (would create a duplicate)
const tokenKey = (name: string) => slug(name).split("-").filter(Boolean).sort().join("|");

export type UploadModalTab = "json" | "detalles" | "subidos" | "categorias";

type Props = {
    initialTab?: UploadModalTab;
    onClose: () => void;
    onEditTopic?: (topic: CustomTopicDoc) => void;
};

// Example the "📄 Plantilla" button downloads: a full valid skeleton (5 categories ×
// 5 levels × 2 questions) with placeholder texts that pass the validator, ready to edit.
function buildTemplate(): UploadTopicContent {
    const categories: UploadTopicContent["categories"] = {};
    for (let c = 1; c <= 5; c++) {
        categories[`Categoría ${c}`] = Array.from({ length: 5 }, (_, level) =>
            Array.from({ length: 2 }, (_, i) => ({
                question: `Edítame: pregunta ${i + 1} del nivel ${level + 1} (categoría ${c})`,
                answer: `Respuesta correcta ${c}-${level + 1}-${i + 1}`,
                wrong: [`Opción incorrecta A ${c}${level}${i}`, `Opción incorrecta B ${c}${level}${i}`, `Opción incorrecta C ${c}${level}${i}`],
            }))
        );
    }
    return { name: "Mi Tema Nuevo", tagline: "Describe tu tema en una línea", group: "coding", categories };
}

function downloadTemplate() {
    const blob = new Blob([JSON.stringify(buildTemplate(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "plantilla-tema.json";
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

// 📥 Subir tema (JSON) + 🏷️ Categorías as a fixed-height, tabbed modal:
// 1·JSON → 2·Detalles → 📚 Subidos · 🏷️ Categorías.
export default function UploadTopicModal({ initialTab = "json", onClose, onEditTopic }: Props) {
    const [tab, setTab] = useState<UploadModalTab>(initialTab);
    const [raw, setRaw] = useState("");
    const [name, setName] = useState("");
    const [tagline, setTagline] = useState("");
    const [group, setGroup] = useState(GROUPS[0].id);
    const [rawGroup, setRawGroup] = useState<string | undefined>(undefined);
    const [isNew, setIsNew] = useState(true);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState("");
    const [uploadError, setUploadError] = useState<ExplainedFirebaseError | null>(null);

    // Categories manager form state
    const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
    const [groupEmoji, setGroupEmoji] = useState("🎓");
    const [groupName, setGroupName] = useState("");
    const [groupBusy, setGroupBusy] = useState(false);
    const [deletingGroup, setDeletingGroup] = useState<CustomGroupDoc | null>(null);
    const [reassignTarget, setReassignTarget] = useState<string>(GROUPS[0].id);
    const [showBuiltIn, setShowBuiltIn] = useState(false);
    const [builtInFilter, setBuiltInFilter] = useState("");
    const [cloningId, setCloningId] = useState<string | null>(null);

    const account = useAccount();
    const visibleTopics = useCustomTopics();
    // 📚 Subidos lists my topics (the admin: everyone's); others' approved ones are only playable
    const uploaded = useMemo(() => visibleTopics.filter((t) => account?.isAdmin || isMine(t, account)), [visibleTopics, account]);
    const customGroups = useCustomGroups();
    const allGroups = useAllGroups();

    const safeGroup = allGroups.some((g) => g.id === group) ? group : allGroups[0].id;

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        addEventListener("keydown", onKey);
        return () => removeEventListener("keydown", onKey);
    }, [onClose]);

    const fencedJson = useMemo(() => stripJsonFences(raw), [raw]);

    // Live validation of the JSON structure & questions
    const { content, contentIssues, count } = useMemo(() => {
        if (!raw.trim()) return { content: null, contentIssues: [] as ValidationIssue[], count: 0 };
        try {
            const parsed = JSON.parse(raw) as UploadTopicContent;
            const issues = analyzeTopicContent(parsed, parsed.name ?? parsed.id ?? "tema");
            const hasErrors = issues.some((i) => i.severity === "error");
            const n = Object.values(parsed.categories ?? {})
                .flat(2)
                .filter(Boolean).length;
            return { content: hasErrors ? null : parsed, contentIssues: issues, count: n };
        } catch (e) {
            return { content: null, contentIssues: [diagnoseJsonError(raw, e)], count: 0 };
        }
    }, [raw]);

    const contentErrors = useMemo(() => contentIssues.filter((i) => i.severity === "error"), [contentIssues]);
    const contentWarnings = useMemo(() => contentIssues.filter((i) => i.severity === "warning"), [contentIssues]);

    // Treat rawGroup as resolved if it matches either exact id or custom-<slug>
    const unresolvedRawGroup = rawGroup && resolveGroupId(rawGroup, allGroups) === null ? rawGroup : undefined;

    // Live metadata validation (1:1 with firestore.rules `isCustomTopic`)
    const metaIssues = useMemo(
        () => analyzeTopicMeta({ name, tagline, group: safeGroup, rawGroup: unresolvedRawGroup }, allGroups),
        [name, tagline, safeGroup, unresolvedRawGroup, allGroups]
    );
    const metaErrors = useMemo(() => metaIssues.filter((i) => i.severity === "error"), [metaIssues]);
    const nameIssue = metaIssues.find((i) => i.field === "name" && i.severity === "error");
    const taglineIssue = metaIssues.find((i) => i.field === "tagline" && i.severity === "error");
    const groupWarning = metaIssues.find((i) => i.field === "group" && i.severity === "warning");

    // The moment the JSON content turns valid, move on to the details (paste → one less click)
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
            if (typeof parsed.group === "string" && parsed.group.trim()) {
                const g = parsed.group.trim();
                setRawGroup(g);
                const resolved = resolveGroupId(g, allGroups);
                setGroup(resolved ?? allGroups[0].id);
            } else {
                setRawGroup(undefined);
            }
        } catch {
            // diagnoseJsonError handles invalid JSON live
        }
    }

    async function pickFile(file: File | undefined) {
        if (!file) return;
        applyJson(await file.text());
    }

    async function quickCreateGroupFromJson() {
        if (!unresolvedRawGroup || groupBusy) return;
        setGroupBusy(true);
        setUploadError(null);
        setNote("");
        try {
            const label = prettifyGroupLabel(unresolvedRawGroup);
            const created = await saveCustomGroup({
                id: customGroupId(unresolvedRawGroup),
                emoji: guessGroupEmoji(unresolvedRawGroup),
                name: label,
            });
            setGroup(created.id);
            setNote(`✅ Categoría "${created.emoji} ${created.name}" creada y seleccionada`);
        } catch (e) {
            console.error("Quick create group failed", e);
            setUploadError(explainFirebaseError(e));
        } finally {
            setGroupBusy(false);
        }
    }

    async function handleSaveGroup() {
        const cleanName = groupName.trim();
        const cleanEmoji = groupEmoji.trim() || DEFAULT_GROUP_EMOJI;
        if (!cleanName || cleanName.length > MAX_GROUP_NAME_CHARS || cleanEmoji.length > MAX_GROUP_EMOJI_CHARS || groupBusy) return;
        setGroupBusy(true);
        setUploadError(null);
        setNote("");
        try {
            const saved = await saveCustomGroup({
                id: editingGroupId ?? undefined,
                emoji: cleanEmoji,
                name: cleanName,
            });
            setNote(
                editingGroupId
                    ? `✅ Categoría actualizada a "${saved.emoji} ${saved.name}"`
                    : `✅ Categoría "${saved.emoji} ${saved.name}" creada`
            );
            setEditingGroupId(null);
            setGroupName("");
            setGroupEmoji("🎓");
        } catch (e) {
            console.error("Save custom group failed", e);
            setUploadError(explainFirebaseError(e));
        } finally {
            setGroupBusy(false);
        }
    }

    function startEditGroup(g: CustomGroupDoc) {
        setEditingGroupId(g.id);
        setGroupEmoji(g.emoji);
        setGroupName(g.name);
        setDeletingGroup(null);
        setUploadError(null);
    }

    function beginDeleteGroup(g: CustomGroupDoc) {
        const topicCount = uploaded.filter((t) => t.group === g.id).length;
        if (topicCount === 0) {
            if (!confirm(`¿Borrar la categoría "${g.emoji} ${g.name}"?`)) return;
            void executeDeleteGroup(g, GROUPS[0].id);
            return;
        }
        const fallback = allGroups.find((x) => x.id !== g.id)?.id ?? GROUPS[0].id;
        setReassignTarget(fallback);
        setDeletingGroup(g);
    }

    async function executeDeleteGroup(g: CustomGroupDoc, targetId: string) {
        setGroupBusy(true);
        setUploadError(null);
        setNote("");
        try {
            const { reassigned } = await deleteCustomGroup(g.id, targetId);
            if (editingGroupId === g.id) {
                setEditingGroupId(null);
                setGroupName("");
            }
            setDeletingGroup(null);
            const targetLabel = allGroups.find((x) => x.id === targetId)?.name ?? targetId;
            setNote(
                reassigned > 0
                    ? `✅ Categoría "${g.name}" borrada (${reassigned} tema${reassigned === 1 ? "" : "s"} movido${reassigned === 1 ? "" : "s"} a ${targetLabel})`
                    : `✅ Categoría "${g.name}" borrada`
            );
        } catch (e) {
            console.error("Delete custom group failed", e);
            setUploadError(explainFirebaseError(e));
        } finally {
            setGroupBusy(false);
        }
    }

    async function cloneOfficial(source: TopicInfo) {
        if (cloningId) return;
        setCloningId(source.id);
        setUploadError(null);
        setNote("");
        try {
            const copy = await cloneBuiltInTopicToCustom(source, new Set(visibleTopics.map((t) => t.id)));
            setNote(`✅ "${copy.name}" duplicado para editar`);
            if (onEditTopic) onEditTopic(copy);
        } catch (e) {
            console.error("Clone built-in topic failed", e);
            setUploadError(explainFirebaseError(e));
        } finally {
            setCloningId(null);
        }
    }

    async function upload() {
        if (!content || metaErrors.length > 0 || busy) return;
        setBusy(true);
        setNote("");
        setUploadError(null);
        const cleanName = name.trim();
        const cleanTagline = tagline.trim();
        try {
            const result = await uploadTopic(content, { name: cleanName, tagline: cleanTagline, group: safeGroup, isNew });
            setNote(
                result.status === "approved"
                    ? `✅ "${cleanName}" subido con ${result.count} preguntas — ya está en su categoría`
                    : `⏳ "${cleanName}" subido con ${result.count} preguntas — pendiente de aprobación del administrador (tú ya puedes jugarlo)`
            );
            setRaw("");
            setRawGroup(undefined);
            setTab("subidos");
        } catch (e) {
            console.error("Upload failed", e);
            setUploadError(
                explainFirebaseError(e, {
                    name: cleanName,
                    tagline: cleanTagline,
                    group: safeGroup,
                    questionCount: count,
                    categories: Object.keys(content.categories),
                })
            );
        } finally {
            setBusy(false);
        }
    }

    function startOver() {
        setRaw("");
        setName("");
        setTagline("");
        setRawGroup(undefined);
        setNote("");
        setUploadError(null);
        setTab("json");
    }

    const input = "bg-white text-black rounded-lg px-3 py-2 w-full";
    const ready = content !== null && metaErrors.length === 0;
    const categoryNames = content ? Object.keys(content.categories) : [];

    // Same id the upload will use (the JSON's id wins over the typed name, like uploadTopic)
    const targetId = content && name.trim() ? uploadTargetId(content.id || name.trim()) : null;
    const replaces = targetId !== null ? (uploaded.find((t) => t.id === targetId) ?? null) : null;
    // Same words in a different order/casing but another id: about to create a duplicate
    const lookalike =
        targetId !== null && replaces === null && name.trim()
            ? (uploaded.find((t) => t.id !== targetId && tokenKey(t.name) === tokenKey(name)) ?? null)
            : null;

    const nameLen = name.trim().length;
    const taglineLen = tagline.trim().length;
    const groupNameLen = groupName.trim().length;
    const groupNameTooLong = groupNameLen > MAX_GROUP_NAME_CHARS;
    const groupFormReady = groupNameLen > 0 && !groupNameTooLong && groupEmoji.trim().length <= MAX_GROUP_EMOJI_CHARS;

    const deletingCount = deletingGroup ? uploaded.filter((t) => t.group === deletingGroup.id).length : 0;

    return (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
            {/* Fixed height, internal layout: header + tabs + panel + footer — the modal never scrolls */}
            <div
                className="bg-[#2a3698] text-white w-full max-w-4xl h-[min(42rem,92dvh)] rounded-xl p-5 text-left shadow-2xl flex flex-col gap-3"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-xl sm:text-2xl font-bold">📥 Contenido</h2>
                    <Tabs
                        label="Gestor de temas y categorías"
                        items={[
                            { value: "json" as const, label: "1 · JSON", done: content !== null },
                            { value: "detalles" as const, label: "2 · Detalles", done: ready && tab !== "detalles", disabled: content === null },
                            { value: "subidos" as const, label: `📚 Subidos (${uploaded.length})` },
                            { value: "categorias" as const, label: `🏷️ Categorías (${allGroups.length})` },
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
                                <label className="bg-white text-[#2a3698] font-bold px-3 py-1.5 rounded-lg cursor-pointer hover:bg-yellow-300">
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
                                placeholder={'{ "name": "Mi Tema", "categories": { … } }\n\nFormato: 5 categorías × 5 niveles × mínimo 2 preguntas.\nCada pregunta: { question, answer, wrong[3], code? }'}
                                spellCheck={false}
                                className={`min-h-0 w-full bg-black/30 border rounded-lg p-3 font-mono text-xs text-white ${
                                    raw.trim() && contentErrors.length > 0 ? "flex-[1] border-red-400/60" : "flex-1 border-white/20"
                                }`}
                            />
                            {raw.trim() && contentIssues.length > 0 && (
                                <div className="flex-[1] min-h-0 overflow-y-auto bg-black/25 border border-white/15 rounded-lg p-3 text-sm space-y-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <p className="font-bold">
                                            {contentErrors.length > 0 && (
                                                <span className="text-red-300">
                                                    {contentErrors.length} error{contentErrors.length === 1 ? "" : "es"} por corregir
                                                </span>
                                            )}
                                            {contentErrors.length > 0 && contentWarnings.length > 0 && <span className="opacity-50"> · </span>}
                                            {contentWarnings.length > 0 && (
                                                <span className="text-amber-200">
                                                    {contentWarnings.length} aviso{contentWarnings.length === 1 ? "" : "s"}
                                                </span>
                                            )}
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
                            <div>
                                <p className="text-green-300 font-bold">
                                    ✓ JSON válido: {count} preguntas · {categoryNames.length} categorías
                                </p>
                                <p className="text-sm opacity-75">{categoryNames.join(" · ")}</p>
                            </div>

                            {replaces && (
                                <p className="bg-yellow-300 text-black font-bold rounded-lg px-3 py-2 text-sm">
                                    ⚠️ Ya existe <b>{replaces.name}</b>: al subir se <u>reemplazará</u> con estas {count} preguntas (no se duplica).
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
                            {groupWarning && unresolvedRawGroup && (
                                <div className="bg-amber-950/60 border border-amber-300/50 rounded-lg px-3 py-2 text-xs leading-relaxed flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <p className="font-bold text-amber-200">⚠️ {groupWarning.message}</p>
                                        {groupWarning.tip && <p className="mt-0.5 opacity-85">💡 {groupWarning.tip}</p>}
                                    </div>
                                    <button
                                        type="button"
                                        disabled={groupBusy}
                                        onClick={quickCreateGroupFromJson}
                                        className="bg-yellow-300 text-black font-bold px-3 py-1.5 rounded-lg cursor-pointer hover:bg-white disabled:opacity-50 shrink-0"
                                    >
                                        {groupBusy
                                            ? "Creando…"
                                            : `➕ Crear categoría "${guessGroupEmoji(unresolvedRawGroup)} ${prettifyGroupLabel(unresolvedRawGroup)}"`}
                                    </button>
                                </div>
                            )}
                            {uploadError && <FirebaseErrorBox error={uploadError} onDismiss={() => setUploadError(null)} />}

                            <div className="grid sm:grid-cols-2 gap-3 content-start">
                                <div className="flex flex-col gap-1 text-sm">
                                    <div className="flex items-baseline justify-between gap-2">
                                        <label htmlFor="upload-topic-name">Nombre del tema (la tarjeta)</label>
                                        <span
                                            className={`text-xs font-mono ${
                                                nameLen > MAX_TOPIC_NAME_CHARS
                                                    ? "text-red-300 font-bold"
                                                    : nameLen === 0
                                                      ? "text-amber-200"
                                                      : "opacity-70"
                                            }`}
                                        >
                                            {nameLen}/{MAX_TOPIC_NAME_CHARS}
                                        </span>
                                    </div>
                                    <input
                                        id="upload-topic-name"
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
                                        <label htmlFor="upload-topic-tagline">Descripción corta</label>
                                        <span className={`text-xs font-mono ${taglineLen > MAX_TAGLINE_CHARS ? "text-red-300 font-bold" : "opacity-70"}`}>
                                            {taglineLen}/{MAX_TAGLINE_CHARS}
                                        </span>
                                    </div>
                                    <input
                                        id="upload-topic-tagline"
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

                                <label className="flex flex-col gap-1 text-sm">
                                    Categoría (grupo donde aparece)
                                    <select className={input} value={safeGroup} onChange={(e) => setGroup(e.target.value)}>
                                        {allGroups.map((g) => (
                                            <option key={g.id} value={g.id}>
                                                {g.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label
                                    className={`flex items-center gap-3 rounded-lg px-3 mt-5 py-2 cursor-pointer border-2 self-start ${
                                        isNew ? "bg-yellow-300 text-black border-black font-bold" : "bg-white/10 border-white/20"
                                    }`}
                                >
                                    <input type="checkbox" checked={isNew} onChange={(e) => setIsNew(e.target.checked)} className="w-5 h-5" />
                                    ✨ Marcar como Nuevo
                                </label>
                            </div>
                        </div>
                    )}

                    {tab === "subidos" && (
                        <div className="flex-1 min-h-0 flex flex-col gap-3">
                            {uploadError && <FirebaseErrorBox error={uploadError} onDismiss={() => setUploadError(null)} />}
                            <div className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1">
                                {uploaded.length === 0 ? (
                                    <p className="opacity-70 text-sm">
                                        Todavía no has subido temas propios. Sube un JSON en <b>1 · JSON</b> o duplica un tema oficial abajo.
                                    </p>
                                ) : (
                                    <ul className="space-y-1.5">
                                        {uploaded.map((t) => (
                                            <li key={t.id} className="flex items-center justify-between gap-3 bg-white/10 rounded-lg px-3 py-2 text-sm">
                                                <span className="min-w-0">
                                                    <b>{t.name}</b>{" "}
                                                    <span className="opacity-70">· {allGroups.find((g) => g.id === t.group)?.name ?? t.group}</span>
                                                    {t.tagline && <span className="block text-xs opacity-60 truncate">{t.tagline}</span>}
                                                    {t.status === "rejected" && t.rejectReason && (
                                                        <span className="block text-xs text-red-200">Motivo del rechazo: {t.rejectReason}</span>
                                                    )}
                                                </span>
                                                <span className="flex items-center gap-2 shrink-0">
                                                    <StatusBadge doc={t} showOwner={!!account?.isAdmin && !isMine(t, account)} />
                                                    {onEditTopic && (
                                                        <button
                                                            type="button"
                                                            onClick={() => onEditTopic(t)}
                                                            className="bg-white/15 hover:bg-yellow-300 hover:text-black font-semibold px-2.5 py-0.5 rounded-md text-xs cursor-pointer"
                                                        >
                                                            ✏️ Editar
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            setTopicIsNew(t.id, !t.isNew).catch((e) => {
                                                                const exp = explainFirebaseError(e);
                                                                setNote(`❌ ${exp.title}: ${exp.cause}`);
                                                            })
                                                        }
                                                        title="Prende o apaga la insignia ✨ Nuevo"
                                                        className={`px-2 py-0.5 rounded-full text-xs font-bold cursor-pointer ${
                                                            t.isNew ? "bg-yellow-300 text-black" : "bg-white/20 hover:bg-white/30"
                                                        }`}
                                                    >
                                                        ✨ {t.isNew ? "Nuevo" : "normal"}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            confirm(`¿Borrar "${t.name}" y todas sus preguntas?`) &&
                                                            deleteCustomTopic(t.id).catch((e) => {
                                                                const exp = explainFirebaseError(e);
                                                                setNote(`❌ ${exp.title}: ${exp.cause}`);
                                                            })
                                                        }
                                                        className="opacity-70 hover:opacity-100 cursor-pointer"
                                                        aria-label={`Borrar ${t.name}`}
                                                    >
                                                        🗑
                                                    </button>
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                )}

                                {/* Read-only built-in topics with 1-click "📋 Duplicar para editar" */}
                                <div className="border-t border-white/15 pt-2.5 space-y-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowBuiltIn((v) => !v)}
                                        className="flex items-center justify-between w-full text-left text-sm font-bold opacity-85 hover:opacity-100 cursor-pointer"
                                    >
                                        <span>📚 Temas oficiales ({TOPICS.length} · solo lectura)</span>
                                        <span className="text-xs underline">{showBuiltIn ? "Ocultar" : "Mostrar para duplicar ▾"}</span>
                                    </button>
                                    {showBuiltIn && (
                                        <div className="space-y-2">
                                            <input
                                                className="bg-white/95 text-black rounded-lg px-3 py-1.5 w-full text-xs"
                                                value={builtInFilter}
                                                onChange={(e) => setBuiltInFilter(e.target.value)}
                                                placeholder="Buscar tema oficial (ej. Java, Design, Sports)…"
                                            />
                                            <ul className="space-y-1">
                                                {TOPICS.filter((bt) => {
                                                    const q = builtInFilter.trim().toLowerCase();
                                                    if (!q) return true;
                                                    return (
                                                        bt.name.toLowerCase().includes(q) ||
                                                        bt.tagline.toLowerCase().includes(q) ||
                                                        bt.group.toLowerCase().includes(q)
                                                    );
                                                }).map((bt) => (
                                                    <li
                                                        key={bt.id}
                                                        className="flex items-center justify-between gap-2 bg-white/5 rounded-lg px-3 py-1.5 text-xs"
                                                    >
                                                        <span className="min-w-0 truncate">
                                                            <b>{bt.name}</b>{" "}
                                                            <span className="opacity-65">· {GROUPS.find((g) => g.id === bt.group)?.name ?? bt.group}</span>
                                                            <span className="ml-1.5 text-[10px] bg-white/15 px-1.5 py-0.5 rounded-full">Oficial</span>
                                                        </span>
                                                        <button
                                                            type="button"
                                                            disabled={cloningId !== null}
                                                            onClick={() => void cloneOfficial(bt)}
                                                            className="bg-white/15 hover:bg-yellow-300 hover:text-black font-semibold px-2.5 py-1 rounded-md cursor-pointer disabled:opacity-40 shrink-0"
                                                        >
                                                            {cloningId === bt.id ? "Duplicando…" : "📋 Duplicar para editar"}
                                                        </button>
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {tab === "categorias" && (
                        <div className="flex-1 min-h-0 flex flex-col gap-3">
                            {uploadError && <FirebaseErrorBox error={uploadError} onDismiss={() => setUploadError(null)} />}

                            {/* Create / Edit form */}
                            <div className="shrink-0 bg-white/10 rounded-xl p-3 space-y-2.5 border border-white/15">
                                <div className="flex flex-wrap items-end gap-2.5">
                                    <label className="flex flex-col gap-1 text-xs w-20 shrink-0">
                                        Emoji
                                        <input
                                            className="bg-white text-black rounded-lg px-2 py-2 text-center text-lg"
                                            value={groupEmoji}
                                            maxLength={MAX_GROUP_EMOJI_CHARS}
                                            onChange={(e) => setGroupEmoji(e.target.value)}
                                            aria-label="Emoji de categoría"
                                        />
                                    </label>
                                    <div className="flex-1 min-w-44 flex flex-col gap-1 text-xs">
                                        <div className="flex items-baseline justify-between">
                                            <label htmlFor="custom-group-name">
                                                {editingGroupId ? "Editar nombre de categoría" : "Nueva categoría"}
                                            </label>
                                            <span className={`font-mono ${groupNameTooLong ? "text-red-300 font-bold" : "opacity-70"}`}>
                                                {groupNameLen}/{MAX_GROUP_NAME_CHARS}
                                            </span>
                                        </div>
                                        <input
                                            id="custom-group-name"
                                            className={`${input} text-sm ${groupNameTooLong ? "ring-2 ring-red-400" : ""}`}
                                            value={groupName}
                                            onChange={(e) => setGroupName(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter" && groupFormReady) void handleSaveGroup();
                                            }}
                                            placeholder="Ej. Universidad, Ciencias, Historia…"
                                        />
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            disabled={!groupFormReady || groupBusy}
                                            onClick={handleSaveGroup}
                                            className="bg-yellow-300 text-black font-bold px-4 py-2 rounded-lg text-sm cursor-pointer hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed"
                                        >
                                            {groupBusy ? "Guardando…" : editingGroupId ? "💾 Guardar" : "➕ Crear"}
                                        </button>
                                        {editingGroupId && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setEditingGroupId(null);
                                                    setGroupName("");
                                                    setGroupEmoji("🎓");
                                                }}
                                                className="bg-white/15 hover:bg-white/25 px-3 py-2 rounded-lg text-sm cursor-pointer"
                                            >
                                                Cancelar
                                            </button>
                                        )}
                                    </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-1">
                                    {SUGGESTED_GROUP_EMOJIS.map((em) => (
                                        <button
                                            key={em}
                                            type="button"
                                            onClick={() => setGroupEmoji(em)}
                                            className={`w-7 h-7 rounded-md text-base cursor-pointer flex items-center justify-center ${
                                                groupEmoji === em ? "bg-yellow-300 ring-2 ring-black" : "bg-white/10 hover:bg-white/25"
                                            }`}
                                            title={`Usar ${em}`}
                                        >
                                            {em}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Safe reassignment prompt when deleting a category that still has topics */}
                            {deletingGroup && (
                                <div className="shrink-0 bg-amber-950/80 border border-amber-300/60 rounded-xl p-3 text-sm space-y-2">
                                    <p className="font-bold text-amber-200">
                                        ⚠️ &quot;{deletingGroup.emoji} {deletingGroup.name}&quot; tiene {deletingCount} tema
                                        {deletingCount === 1 ? "" : "s"} subido{deletingCount === 1 ? "" : "s"}.
                                    </p>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <label className="text-xs opacity-90" htmlFor="reassign-group-select">
                                            Mover esos temas a:
                                        </label>
                                        <select
                                            id="reassign-group-select"
                                            className="bg-white text-black rounded-lg px-2.5 py-1 text-xs font-semibold"
                                            value={reassignTarget}
                                            onChange={(e) => setReassignTarget(e.target.value)}
                                        >
                                            {allGroups
                                                .filter((x) => x.id !== deletingGroup.id)
                                                .map((x) => (
                                                    <option key={x.id} value={x.id}>
                                                        {x.name}
                                                    </option>
                                                ))}
                                        </select>
                                        <button
                                            type="button"
                                            disabled={groupBusy}
                                            onClick={() => void executeDeleteGroup(deletingGroup, reassignTarget)}
                                            className="bg-red-500 hover:bg-red-400 text-white font-bold text-xs px-3 py-1.5 rounded-lg cursor-pointer"
                                        >
                                            Mover y borrar categoría
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setDeletingGroup(null)}
                                            className="bg-white/15 hover:bg-white/25 text-xs px-2.5 py-1.5 rounded-lg cursor-pointer"
                                        >
                                            Cancelar
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Category list: custom first (editable/deletable), then official read-only */}
                            <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-1">
                                {customGroups.map((g) => {
                                    const tCount = visibleTopics.filter((t) => t.group === g.id).length;
                                    const editable = canEdit(g, account);
                                    return (
                                        <div
                                            key={g.id}
                                            className={`flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm border ${
                                                editingGroupId === g.id ? "bg-yellow-300/20 border-yellow-300" : "bg-white/10 border-transparent"
                                            }`}
                                        >
                                            <span className="min-w-0 truncate">
                                                <span className="mr-1.5">{g.emoji}</span>
                                                <b>{g.name}</b>{" "}
                                                <span className="text-xs opacity-65">
                                                    · {tCount} tema{tCount === 1 ? "" : "s"}
                                                </span>
                                            </span>
                                            <span className="flex items-center gap-2 shrink-0">
                                                <StatusBadge doc={g} showOwner={!isMine(g, account)} />
                                                {editable && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            onClick={() => startEditGroup(g)}
                                                            className="bg-white/15 hover:bg-yellow-300 hover:text-black px-2 py-0.5 rounded text-xs font-semibold cursor-pointer"
                                                        >
                                                            ✏️ Editar
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => beginDeleteGroup(g)}
                                                            className="opacity-70 hover:opacity-100 cursor-pointer"
                                                            aria-label={`Borrar categoría ${g.name}`}
                                                        >
                                                            🗑
                                                        </button>
                                                    </>
                                                )}
                                            </span>
                                        </div>
                                    );
                                })}

                                {GROUPS.map((g) => (
                                    <div key={g.id} className="flex items-center justify-between gap-3 bg-white/5 rounded-lg px-3 py-2 text-sm opacity-80">
                                        <span className="truncate font-medium">{g.name}</span>
                                        <span className="text-[11px] bg-white/15 px-2 py-0.5 rounded-full shrink-0">Oficial</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                {/* One contextual main action per tab, always visible */}
                <div className="shrink-0 flex items-center justify-between gap-3 border-t border-white/15 pt-3">
                    <p className="text-sm text-yellow-300 min-h-5 flex-1 truncate">{note}</p>
                    {tab === "json" && (
                        <button
                            type="button"
                            disabled={content === null}
                            onClick={() => setTab("detalles")}
                            className="bg-white text-[#2a3698] font-bold text-xl px-6 py-2 rounded-lg cursor-pointer hover:bg-yellow-300 disabled:opacity-40 disabled:cursor-not-allowed"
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
                    {(tab === "subidos" || tab === "categorias") && (
                        <button
                            type="button"
                            onClick={startOver}
                            className="bg-white text-[#2a3698] font-bold text-xl px-6 py-2 rounded-lg cursor-pointer hover:bg-yellow-300"
                        >
                            ➕ Subir tema
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}

function FirebaseErrorBox({ error, onDismiss }: { error: ExplainedFirebaseError; onDismiss: () => void }) {
    return (
        <div className="shrink-0 bg-red-950/80 border border-red-400/70 rounded-lg px-3 py-2.5 text-xs space-y-1">
            <div className="flex items-start justify-between gap-2">
                <p className="font-bold text-red-200 text-sm">❌ {error.title}</p>
                <button type="button" onClick={onDismiss} className="opacity-70 hover:opacity-100 cursor-pointer" aria-label="Cerrar error">
                    ✕
                </button>
            </div>
            <p>{error.cause}</p>
            {error.tips.length > 0 && (
                <ul className="list-disc ml-4 space-y-0.5 opacity-90">
                    {error.tips.map((t, i) => (
                        <li key={i}>💡 {t}</li>
                    ))}
                </ul>
            )}
            <p className="opacity-60 font-mono text-[11px]">Código: {error.code}</p>
        </div>
    );
}
