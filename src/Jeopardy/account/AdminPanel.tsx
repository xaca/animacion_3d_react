import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { deleteCustomGroup, reviewCustomGroup, useAllGroups, useCustomGroups } from "../multiplayer/customGroups";
import { deleteCustomTopic, explainFirebaseError, reviewCustomTopic, useCustomTopics, type CustomTopicDoc } from "../multiplayer/customTopics";
import { deleteRoom, topicLabel, type Room } from "../multiplayer/roomService";
import Tabs from "../multiplayer/Tabs";
import {
    adoptLegacyContent,
    createInvite,
    defaultInviteMessage,
    deleteInvite,
    gmailUrl,
    inviteLink,
    isValidEmail,
    mailtoUrl,
    reopenInvite,
    revokeInvite,
    setTeacherAutoApprove,
    setTeacherStatus,
    watchInvites,
    watchRooms,
    watchTeachers,
    whatsappUrl,
    type LegacyReport,
} from "./adminService";
import { emailJsEnabled, sendInviteEmail } from "./emailjs";
import type { ReviewStatus } from "./ownership";
import { refreshSession, type Account, type InviteDoc, type UserDoc } from "./session";
import StatusBadge from "./StatusBadge";
import { panelCard, smallButton } from "./panelStyles";
import { PanelHeader } from "./TeacherPanel";

const TopicEditorModal = lazy(() => import("../multiplayer/setup/TopicEditorModal"));

type Tab = "review" | "teachers" | "invites" | "content" | "rooms" | "maintenance";

type Props = {
    account: Account;
    onPanel: () => void;
    onHome: () => void;
};

const input = "bg-white text-black rounded-lg px-3 py-2";

function errorText(e: unknown) {
    const exp = explainFirebaseError(e);
    return `❌ ${exp.title}: ${exp.cause}`;
}

const ago = (t?: number) => {
    if (!t) return "—";
    const min = Math.round((Date.now() - t) / 60_000);
    if (min < 60) return `hace ${min} min`;
    const h = Math.round(min / 60);
    if (h < 48) return `hace ${h} h`;
    return `hace ${Math.round(h / 24)} días`;
};

export default function AdminPanel({ account, onPanel, onHome }: Props) {
    const [tab, setTab] = useState<Tab>("review");
    const [teachers, setTeachers] = useState<UserDoc[]>([]);
    const [invites, setInvites] = useState<InviteDoc[]>([]);
    const [rooms, setRooms] = useState<Room[]>([]);
    const [note, setNote] = useState("");
    const topics = useCustomTopics(); // the admin sees every topic
    const groups = useCustomGroups();

    useEffect(() => watchTeachers(setTeachers, (e) => setNote(errorText(e))), []);
    useEffect(() => watchInvites(setInvites, (e) => setNote(errorText(e))), []);
    useEffect(() => watchRooms(setRooms, (e) => setNote(errorText(e))), []);

    const pendingTopics = topics.filter((t) => t.status === "pending");
    const pendingGroups = groups.filter((g) => g.status === "pending");
    const pendingCount = pendingTopics.length + pendingGroups.length;

    return (
        <div className="min-h-screen bg-[#2a3698] text-white p-4 sm:p-8">
            <div className="max-w-6xl mx-auto flex flex-col gap-5">
                <PanelHeader account={account} title="Administración">
                    <button className={smallButton} onClick={onHome}>
                        🏠 Inicio
                    </button>
                    <button className={smallButton} onClick={onPanel}>
                        🧑‍🏫 Panel docente
                    </button>
                </PanelHeader>

                <Tabs
                    label="Secciones de administración"
                    items={[
                        { value: "review" as const, label: `🔎 Revisión (${pendingCount})` },
                        { value: "teachers" as const, label: `🧑‍🏫 Docentes (${teachers.length})` },
                        { value: "invites" as const, label: `✉️ Invitaciones (${invites.filter((i) => i.status === "pending").length})` },
                        { value: "content" as const, label: `📚 Contenido (${topics.length})` },
                        { value: "rooms" as const, label: `🎮 Salas (${rooms.length})` },
                        { value: "maintenance" as const, label: "🧰 Mantenimiento" },
                    ]}
                    value={tab}
                    onChange={(t) => {
                        setTab(t);
                        setNote("");
                    }}
                />

                {note && (
                    <p className="bg-white/10 rounded-lg px-3 py-2 text-sm text-yellow-200 flex justify-between gap-3">
                        <span>{note}</span>
                        <button className="opacity-70 hover:opacity-100 cursor-pointer" onClick={() => setNote("")} aria-label="Cerrar aviso">
                            ✕
                        </button>
                    </p>
                )}

                {tab === "review" && <ReviewTab topics={pendingTopics} groups={pendingGroups} setNote={setNote} />}
                {tab === "teachers" && <TeachersTab teachers={teachers} topics={topics} me={account} setNote={setNote} />}
                {tab === "invites" && <InvitesTab invites={invites} setNote={setNote} />}
                {tab === "content" && <ContentTab topics={topics} teachers={teachers} setNote={setNote} />}
                {tab === "rooms" && <RoomsTab rooms={rooms} teachers={teachers} setNote={setNote} />}
                {tab === "maintenance" && <MaintenanceTab setNote={setNote} />}
            </div>
        </div>
    );
}

type SetNote = (text: string) => void;

// ----- Review queue --------------------------------------------------------------

function ReviewActions({ onDecide }: { onDecide: (decision: "approved" | "rejected", reason: string) => Promise<void> }) {
    const [rejecting, setRejecting] = useState(false);
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);

    async function decide(decision: "approved" | "rejected") {
        setBusy(true);
        try {
            await onDecide(decision, reason);
        } finally {
            setBusy(false);
        }
    }

    if (rejecting) {
        return (
            <span className="flex flex-wrap items-center gap-2">
                <input
                    className={`${input} text-sm py-1`}
                    value={reason}
                    maxLength={300}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Motivo (lo verá el docente)"
                    autoFocus
                />
                <button className={smallButton} disabled={busy} onClick={() => void decide("rejected")}>
                    ❌ Rechazar
                </button>
                <button className="underline text-sm cursor-pointer" onClick={() => setRejecting(false)}>
                    Cancelar
                </button>
            </span>
        );
    }
    return (
        <span className="flex items-center gap-2">
            <button className={`${smallButton} bg-green-500/40`} disabled={busy} onClick={() => void decide("approved")}>
                ✅ Aprobar
            </button>
            <button className={smallButton} disabled={busy} onClick={() => setRejecting(true)}>
                ❌ Rechazar…
            </button>
        </span>
    );
}

function ReviewTab({ topics, groups, setNote }: { topics: CustomTopicDoc[]; groups: ReturnType<typeof useCustomGroups>; setNote: SetNote }) {
    const allGroups = useAllGroups();
    const [preview, setPreview] = useState<CustomTopicDoc | null>(null);

    async function decideTopic(t: CustomTopicDoc, decision: "approved" | "rejected", reason: string) {
        try {
            await reviewCustomTopic(t.id, decision, reason);
            setNote(decision === "approved" ? `✅ "${t.name}" aprobado: ya lo ven todos los docentes` : `❌ "${t.name}" rechazado`);
        } catch (e) {
            setNote(errorText(e));
        }
    }

    return (
        <div className="flex flex-col gap-4">
            <section className={panelCard}>
                <h2 className="text-xl font-bold mb-3">Temas pendientes ({topics.length})</h2>
                {topics.length === 0 ? (
                    <p className="opacity-70 text-sm">Nada por revisar ✨</p>
                ) : (
                    <ul className="space-y-2">
                        {topics.map((t) => (
                            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 bg-white/10 rounded-lg px-3 py-2 text-sm">
                                <span className="min-w-0">
                                    <b>{t.name}</b> <span className="opacity-70">· {allGroups.find((g) => g.id === t.group)?.name ?? t.group}</span>
                                    <span className="block text-xs opacity-70">
                                        👤 {t.ownerName ?? "sin dueño"} · {ago(t.updatedAt ?? t.createdAt)}
                                    </span>
                                </span>
                                <span className="flex flex-wrap items-center gap-2">
                                    <button className={smallButton} onClick={() => setPreview(t)}>
                                        👁 Revisar preguntas
                                    </button>
                                    <ReviewActions onDecide={(d, r) => decideTopic(t, d, r)} />
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className={panelCard}>
                <h2 className="text-xl font-bold mb-3">Categorías pendientes ({groups.length})</h2>
                {groups.length === 0 ? (
                    <p className="opacity-70 text-sm">Nada por revisar ✨</p>
                ) : (
                    <ul className="space-y-2">
                        {groups.map((g) => (
                            <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 bg-white/10 rounded-lg px-3 py-2 text-sm">
                                <span>
                                    {g.emoji} <b>{g.name}</b> <span className="text-xs opacity-70">👤 {g.ownerName ?? "sin dueño"}</span>
                                </span>
                                <ReviewActions
                                    onDecide={async (d, r) => {
                                        try {
                                            await reviewCustomGroup(g.id, d, r);
                                            setNote(d === "approved" ? `✅ Categoría "${g.name}" aprobada` : `❌ Categoría "${g.name}" rechazada`);
                                        } catch (e) {
                                            setNote(errorText(e));
                                        }
                                    }}
                                />
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <Suspense fallback={null}>
                {preview && <TopicEditorModal topic={preview} onClose={() => setPreview(null)} onSaved={(t) => setPreview(t)} />}
            </Suspense>
        </div>
    );
}

// ----- Teachers ------------------------------------------------------------------

function TeachersTab({ teachers, topics, me, setNote }: { teachers: UserDoc[]; topics: CustomTopicDoc[]; me: Account; setNote: SetNote }) {
    async function run(action: () => Promise<void>, ok: string) {
        try {
            await action();
            setNote(ok);
        } catch (e) {
            setNote(errorText(e));
        }
    }

    return (
        <section className={panelCard}>
            <h2 className="text-xl font-bold mb-1">Docentes</h2>
            <p className="text-sm opacity-75 mb-3">
                <b>Auto-aprobación</b>: sus temas se publican sin revisión. <b>Desactivar</b> bloquea al instante crear salas y cambiar
                contenido (las reglas de Firestore lo impiden), sin borrar nada.
            </p>
            {teachers.length === 0 ? (
                <p className="opacity-70 text-sm">Aún no hay docentes. Invita a alguien en ✉️ Invitaciones.</p>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead className="text-left opacity-70">
                            <tr>
                                <th className="py-1 pr-3">Docente</th>
                                <th className="py-1 pr-3">Último ingreso</th>
                                <th className="py-1 pr-3">Temas</th>
                                <th className="py-1 pr-3">Auto-aprobación</th>
                                <th className="py-1 pr-3">Estado</th>
                            </tr>
                        </thead>
                        <tbody>
                            {teachers.map((t) => {
                                const owned = topics.filter((x) => x.ownerUid === t.uid);
                                const self = t.uid === me.uid;
                                return (
                                    <tr key={t.uid} className="border-t border-white/10">
                                        <td className="py-2 pr-3">
                                            <b>{t.name}</b> {self && <span className="text-xs opacity-70">(tú)</span>}
                                            <span className="block text-xs opacity-70">{t.email}</span>
                                        </td>
                                        <td className="py-2 pr-3">{ago(t.lastLoginAt)}</td>
                                        <td className="py-2 pr-3">
                                            {owned.length}
                                            {owned.some((x) => x.status === "pending") && (
                                                <span className="text-xs opacity-80"> (⏳ {owned.filter((x) => x.status === "pending").length})</span>
                                            )}
                                        </td>
                                        <td className="py-2 pr-3">
                                            <label className="inline-flex items-center gap-2 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    className="w-4 h-4"
                                                    checked={t.autoApprove}
                                                    onChange={(e) =>
                                                        void run(async () => {
                                                            await setTeacherAutoApprove(t.uid, e.target.checked);
                                                            if (self) await refreshSession();
                                                        }, `${t.name}: auto-aprobación ${e.target.checked ? "activada" : "desactivada"}`)
                                                    }
                                                />
                                                {t.autoApprove ? "Sí" : "No"}
                                            </label>
                                        </td>
                                        <td className="py-2 pr-3">
                                            {self ? (
                                                <span className="opacity-70">Activo</span>
                                            ) : (
                                                <button
                                                    className={smallButton}
                                                    onClick={() =>
                                                        void run(
                                                            () => setTeacherStatus(t.uid, t.status === "active" ? "disabled" : "active"),
                                                            `${t.name}: ${t.status === "active" ? "desactivado" : "activado"}`
                                                        )
                                                    }
                                                >
                                                    {t.status === "active" ? "🟢 Activo · Desactivar" : "⛔ Desactivado · Activar"}
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}

// ----- Invitations -----------------------------------------------------------------

function SharePanel({ invite, setNote }: { invite: InviteDoc; setNote: SetNote }) {
    const link = inviteLink(invite.email);
    const initial = useMemo(() => defaultInviteMessage(invite, link), [invite, link]);
    const [subject, setSubject] = useState(initial.subject);
    const [body, setBody] = useState(initial.body);
    const [sending, setSending] = useState(false);

    async function copy(text: string, what: string) {
        try {
            await navigator.clipboard.writeText(text);
            setNote(`📋 ${what} copiado`);
        } catch {
            setNote("No se pudo copiar: selecciona el texto y cópialo a mano.");
        }
    }

    async function sendAuto() {
        setSending(true);
        try {
            await sendInviteEmail(invite.email, subject, body);
            setNote(`📧 Correo enviado a ${invite.email}`);
        } catch (e) {
            setNote(`❌ ${String(e)}`);
        } finally {
            setSending(false);
        }
    }

    const open = (url: string) => window.open(url, "_blank", "noopener");

    return (
        <div className="mt-2 bg-black/20 rounded-lg p-3 flex flex-col gap-2">
            <label className="text-xs opacity-80">
                Asunto
                <input className={`${input} w-full text-sm mt-1`} value={subject} onChange={(e) => setSubject(e.target.value)} />
            </label>
            <label className="text-xs opacity-80">
                Mensaje (puedes editarlo antes de enviarlo)
                <textarea className={`${input} w-full text-sm mt-1 h-44 font-mono`} value={body} onChange={(e) => setBody(e.target.value)} />
            </label>
            <div className="flex flex-wrap gap-2">
                <button className={`${smallButton} bg-green-600/60`} onClick={() => open(whatsappUrl(body))}>
                    💬 WhatsApp
                </button>
                <button className={smallButton} onClick={() => open(gmailUrl(invite.email, subject, body))}>
                    📧 Gmail
                </button>
                <button className={smallButton} onClick={() => (location.href = mailtoUrl(invite.email, subject, body))}>
                    ✉️ App de correo
                </button>
                <button className={smallButton} onClick={() => void copy(body, "Mensaje")}>
                    📋 Copiar mensaje
                </button>
                <button className={smallButton} onClick={() => void copy(link, "Enlace")}>
                    🔗 Copiar enlace
                </button>
                {emailJsEnabled && (
                    <button className={`${smallButton} bg-yellow-300/40`} disabled={sending} onClick={() => void sendAuto()}>
                        {sending ? "Enviando…" : "🚀 Enviar automáticamente"}
                    </button>
                )}
            </div>
            {emailJsEnabled && (
                <p className="text-xs opacity-70">
                    💡 Los primeros correos automáticos suelen llegar a <b>Spam</b>. Avísale al docente por WhatsApp que lo busque ahí y lo
                    marque como “No es spam”; los siguientes llegarán a la bandeja de entrada. El botón 📧 Gmail (enviado a mano desde tu
                    correo) casi nunca cae en spam.
                </p>
            )}
        </div>
    );
}

function InvitesTab({ invites, setNote }: { invites: InviteDoc[]; setNote: SetNote }) {
    const [email, setEmail] = useState("");
    const [autoApprove, setAutoApprove] = useState(false);
    const [noteText, setNoteText] = useState("");
    const [busy, setBusy] = useState(false);
    const [sharing, setSharing] = useState<string | null>(null);

    async function invite() {
        if (!isValidEmail(email) || busy) return;
        setBusy(true);
        try {
            const inv = await createInvite(email, autoApprove, noteText);
            setNote(`✅ Invitación creada para ${inv.email}. Envíala con los botones de abajo.`);
            setEmail("");
            setNoteText("");
            setSharing(inv.email);
        } catch (e) {
            setNote(e instanceof Error && !("code" in e) ? `❌ ${e.message}` : errorText(e));
        } finally {
            setBusy(false);
        }
    }

    async function run(action: () => Promise<void>, ok: string) {
        try {
            await action();
            setNote(ok);
        } catch (e) {
            setNote(errorText(e));
        }
    }

    const label: Record<InviteDoc["status"], string> = { pending: "⏳ Pendiente", accepted: "✅ Aceptada", revoked: "⛔ Cancelada" };

    return (
        <div className="flex flex-col gap-4">
            <section className={panelCard}>
                <h2 className="text-xl font-bold mb-1">Invitar docente</h2>
                <p className="text-sm opacity-75 mb-3">
                    Usa el correo de Google del docente (Gmail o cuenta institucional de Google). La invitación se acepta sola cuando inicia
                    sesión con ese correo.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                    <input
                        className={`${input} flex-1 min-w-60`}
                        type="email"
                        placeholder="docente@gmail.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && void invite()}
                    />
                    <input className={`${input} flex-1 min-w-48`} placeholder="Nota (opcional, p. ej. Java 2027-1)" value={noteText} onChange={(e) => setNoteText(e.target.value)} />
                    <label className="flex items-center gap-2 text-sm cursor-pointer">
                        <input type="checkbox" className="w-4 h-4" checked={autoApprove} onChange={(e) => setAutoApprove(e.target.checked)} />
                        Auto-aprobación
                    </label>
                    <button className={smallButton} disabled={busy || !isValidEmail(email)} onClick={() => void invite()}>
                        ➕ Invitar
                    </button>
                </div>
            </section>

            <section className={panelCard}>
                <h2 className="text-xl font-bold mb-3">Invitaciones ({invites.length})</h2>
                {invites.length === 0 ? (
                    <p className="opacity-70 text-sm">Sin invitaciones todavía.</p>
                ) : (
                    <ul className="space-y-2">
                        {invites.map((i) => (
                            <li key={i.email} className="bg-white/10 rounded-lg px-3 py-2 text-sm">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="min-w-0">
                                        <b>{i.email}</b> <span className="opacity-80">· {label[i.status]}</span>
                                        {i.autoApprove && <span className="ml-2 text-xs bg-green-400/30 px-2 rounded-full">Auto-aprobación</span>}
                                        <span className="block text-xs opacity-70">
                                            Creada {ago(i.createdAt)}
                                            {i.acceptedAt ? ` · aceptada ${ago(i.acceptedAt)}` : ""}
                                            {i.note ? ` · ${i.note}` : ""}
                                        </span>
                                    </span>
                                    <span className="flex flex-wrap gap-2">
                                        {i.status === "pending" && (
                                            <button className={smallButton} onClick={() => setSharing(sharing === i.email ? null : i.email)}>
                                                {sharing === i.email ? "Ocultar" : "📤 Compartir"}
                                            </button>
                                        )}
                                        {i.status === "pending" && (
                                            <button className={smallButton} onClick={() => void run(() => revokeInvite(i.email), `⛔ Invitación de ${i.email} cancelada`)}>
                                                Cancelar
                                            </button>
                                        )}
                                        {i.status === "revoked" && (
                                            <button className={smallButton} onClick={() => void run(() => reopenInvite(i.email), `↩️ Invitación de ${i.email} reactivada`)}>
                                                Reactivar
                                            </button>
                                        )}
                                        {i.status !== "pending" && (
                                            <button
                                                className="opacity-70 hover:opacity-100 cursor-pointer"
                                                aria-label={`Borrar invitación de ${i.email}`}
                                                onClick={() => void run(() => deleteInvite(i.email), `🗑 Invitación de ${i.email} borrada`)}
                                            >
                                                🗑
                                            </button>
                                        )}
                                    </span>
                                </div>
                                {sharing === i.email && i.status === "pending" && <SharePanel invite={i} setNote={setNote} />}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
}

// ----- All content -------------------------------------------------------------------

function ContentTab({ topics, teachers, setNote }: { topics: CustomTopicDoc[]; teachers: UserDoc[]; setNote: SetNote }) {
    const allGroups = useAllGroups();
    const groups = useCustomGroups();
    const [owner, setOwner] = useState("all");
    const [status, setStatus] = useState<"all" | ReviewStatus>("all");
    const [editing, setEditing] = useState<CustomTopicDoc | null>(null);

    const shown = topics.filter((t) => (owner === "all" || (t.ownerUid ?? "") === owner) && (status === "all" || (t.status ?? "approved") === status));

    async function remove(t: CustomTopicDoc) {
        if (!confirm(`¿Borrar "${t.name}" (de ${t.ownerName ?? "sin dueño"}) y todas sus preguntas?`)) return;
        try {
            await deleteCustomTopic(t.id);
            setNote(`🗑 "${t.name}" borrado`);
        } catch (e) {
            setNote(errorText(e));
        }
    }

    return (
        <div className="flex flex-col gap-4">
            <section className={panelCard}>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <h2 className="text-xl font-bold">Temas de todos ({shown.length})</h2>
                    <div className="flex flex-wrap gap-2 text-sm">
                        <select className={`${input} py-1`} value={owner} onChange={(e) => setOwner(e.target.value)}>
                            <option value="all">Todos los docentes</option>
                            {teachers.map((t) => (
                                <option key={t.uid} value={t.uid}>
                                    {t.name}
                                </option>
                            ))}
                            <option value="">Sin dueño (antiguos)</option>
                        </select>
                        <select className={`${input} py-1`} value={status} onChange={(e) => setStatus(e.target.value as "all" | ReviewStatus)}>
                            <option value="all">Todos los estados</option>
                            <option value="approved">✅ Aprobados</option>
                            <option value="pending">⏳ Pendientes</option>
                            <option value="rejected">❌ Rechazados</option>
                        </select>
                    </div>
                </div>
                <ul className="space-y-1.5">
                    {shown.map((t) => (
                        <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 bg-white/10 rounded-lg px-3 py-2 text-sm">
                            <span className="min-w-0">
                                <b>{t.name}</b> <span className="opacity-70">· {allGroups.find((g) => g.id === t.group)?.name ?? t.group}</span>
                                <span className="block text-xs opacity-60">{t.id}</span>
                            </span>
                            <span className="flex flex-wrap items-center gap-2">
                                <StatusBadge doc={t} showOwner />
                                {t.status !== "approved" && t.status !== undefined && (
                                    <button
                                        className={smallButton}
                                        onClick={() =>
                                            reviewCustomTopic(t.id, "approved").then(
                                                () => setNote(`✅ "${t.name}" aprobado`),
                                                (e) => setNote(errorText(e))
                                            )
                                        }
                                    >
                                        ✅ Aprobar
                                    </button>
                                )}
                                <button className={smallButton} onClick={() => setEditing(t)}>
                                    ✏️ Editar
                                </button>
                                <button className="opacity-70 hover:opacity-100 cursor-pointer" onClick={() => void remove(t)} aria-label={`Borrar ${t.name}`}>
                                    🗑
                                </button>
                            </span>
                        </li>
                    ))}
                </ul>
            </section>

            <section className={panelCard}>
                <h2 className="text-xl font-bold mb-3">Categorías personalizadas ({groups.length})</h2>
                <ul className="space-y-1.5">
                    {groups.map((g) => (
                        <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 bg-white/10 rounded-lg px-3 py-2 text-sm">
                            <span>
                                {g.emoji} <b>{g.name}</b> <span className="text-xs opacity-60">{g.id}</span>
                            </span>
                            <span className="flex items-center gap-2">
                                <StatusBadge doc={g} showOwner />
                                <button
                                    className="opacity-70 hover:opacity-100 cursor-pointer"
                                    aria-label={`Borrar categoría ${g.name}`}
                                    onClick={() =>
                                        confirm(`¿Borrar la categoría "${g.name}"? Sus temas pasan a la primera categoría oficial.`) &&
                                        deleteCustomGroup(g.id).then(
                                            ({ reassigned }) => setNote(`🗑 Categoría "${g.name}" borrada (${reassigned} temas movidos)`),
                                            (e) => setNote(errorText(e))
                                        )
                                    }
                                >
                                    🗑
                                </button>
                            </span>
                        </li>
                    ))}
                </ul>
            </section>

            <Suspense fallback={null}>
                {editing && <TopicEditorModal topic={editing} onClose={() => setEditing(null)} onSaved={(t) => setEditing(t)} />}
            </Suspense>
        </div>
    );
}

// ----- Live rooms ----------------------------------------------------------------------

function RoomsTab({ rooms, teachers, setNote }: { rooms: Room[]; teachers: UserDoc[]; setNote: SetNote }) {
    const hostName = (uid?: string) => (uid ? (teachers.find((t) => t.uid === uid)?.name ?? uid.slice(0, 8)) : "— (antes de las cuentas)");
    const status: Record<string, string> = { setup: "⚙️ Configurando", lobby: "🚪 Sala de espera", board: "🎯 Jugando", question: "❓ Pregunta", end: "🏁 Terminado" };

    async function close(r: Room) {
        if (!confirm(`¿Cerrar la sala ${r.code}? Los jugadores conectados salen del juego.`)) return;
        try {
            await deleteRoom(r.code);
            setNote(`🗑 Sala ${r.code} cerrada`);
        } catch (e) {
            setNote(errorText(e));
        }
    }

    return (
        <section className={panelCard}>
            <h2 className="text-xl font-bold mb-3">Salas ({rooms.length})</h2>
            {rooms.length === 0 ? (
                <p className="opacity-70 text-sm">No hay salas abiertas.</p>
            ) : (
                <ul className="space-y-1.5">
                    {rooms.map((r) => (
                        <li key={r.code} className="flex flex-wrap items-center justify-between gap-2 bg-white/10 rounded-lg px-3 py-2 text-sm">
                            <span className="min-w-0">
                                <b className="font-mono text-lg">{r.code}</b> <span className="opacity-80">· {status[r.status] ?? r.status}</span>
                                <span className="block text-xs opacity-70">
                                    👤 {hostName(r.hostUid)} · {topicLabel(r)} · {Object.keys(r.players ?? {}).length} jugadores · {ago(r.createdAt)}
                                </span>
                            </span>
                            <button className={smallButton} onClick={() => void close(r)}>
                                Cerrar sala
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

// ----- Maintenance ----------------------------------------------------------------------

function MaintenanceTab({ setNote }: { setNote: SetNote }) {
    const [report, setReport] = useState<LegacyReport | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        adoptLegacyContent(true).then(setReport, (e) => setNote(errorText(e)));
    }, [setNote]);

    async function adopt() {
        setBusy(true);
        try {
            const done = await adoptLegacyContent();
            setNote(`✅ Adoptados: ${done.topics} temas, ${done.groups} categorías y ${done.questions} preguntas (ahora tuyos y aprobados)`);
            setReport(await adoptLegacyContent(true));
        } catch (e) {
            setNote(errorText(e));
        } finally {
            setBusy(false);
        }
    }

    const pending = report ? report.topics + report.groups + report.questions : 0;

    return (
        <section className={panelCard}>
            <h2 className="text-xl font-bold mb-1">Contenido sin dueño</h2>
            <p className="text-sm opacity-75 mb-3">
                Los temas, categorías y preguntas subidos antes de las cuentas no tienen dueño ni estado, así que los docentes no los ven.
                Adóptalos una vez: pasan a ser tuyos y quedan aprobados para todos.
            </p>
            {report === null ? (
                <p className="text-sm opacity-70">Revisando…</p>
            ) : pending === 0 ? (
                <p className="text-sm">✅ Todo el contenido tiene dueño.</p>
            ) : (
                <div className="flex flex-wrap items-center gap-3">
                    <p className="text-sm">
                        {report.topics} temas · {report.groups} categorías · {report.questions} preguntas sin dueño
                    </p>
                    <button className={smallButton} disabled={busy} onClick={() => void adopt()}>
                        {busy ? "Adoptando…" : "🧲 Adoptar contenido existente"}
                    </button>
                </div>
            )}
        </section>
    );
}
