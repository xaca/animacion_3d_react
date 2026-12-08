import { lazy, Suspense, useMemo, useState } from "react";
import { useAllGroups, useCustomGroups } from "../multiplayer/customGroups";
import { deleteCustomTopic, explainFirebaseError, useCustomTopics, type CustomTopicDoc } from "../multiplayer/customTopics";
import type { UploadModalTab } from "../multiplayer/setup/UploadTopicModal";
import { isMine } from "./ownership";
import { signOutUser, type Account } from "./session";
import { bigButton, panelCard, smallButton } from "./panelStyles";
import StatusBadge from "./StatusBadge";

// The content tools are heavy and teacher-only: downloaded when opened
const UploadTopicModal = lazy(() => import("../multiplayer/setup/UploadTopicModal"));
const TopicEditorModal = lazy(() => import("../multiplayer/setup/TopicEditorModal"));

type Props = {
    account: Account;
    onHost: () => void;
    onAdmin: () => void;
    onHome: () => void;
};


export function PanelHeader({ account, title, children }: { account: Account; title: string; children?: React.ReactNode }) {
    return (
        <header className="flex flex-wrap items-center gap-3 justify-between">
            <div className="flex items-center gap-3 min-w-0">
                {account.photoURL ? (
                    <img src={account.photoURL} alt="" className="w-12 h-12 rounded-full border-2 border-white/40" referrerPolicy="no-referrer" />
                ) : (
                    <span className="w-12 h-12 rounded-full bg-white/20 grid place-items-center text-2xl">🧑‍🏫</span>
                )}
                <div className="min-w-0">
                    <h1 className="text-2xl sm:text-3xl font-bold truncate">{title}</h1>
                    <p className="text-sm opacity-80 truncate">
                        {account.name} · {account.email}
                        {account.isAdmin && <span className="ml-2 bg-yellow-300 text-black px-2 rounded-full text-xs font-bold">Admin</span>}
                        {!account.isAdmin && account.autoApprove && (
                            <span className="ml-2 bg-green-400/30 px-2 rounded-full text-xs font-bold">Auto-aprobación</span>
                        )}
                    </p>
                </div>
            </div>
            <div className="flex flex-wrap gap-2">
                {children}
                <button className={smallButton} onClick={() => void signOutUser()}>
                    Cerrar sesión
                </button>
            </div>
        </header>
    );
}

export default function TeacherPanel({ account, onHost, onAdmin, onHome }: Props) {
    const visible = useCustomTopics();
    const groups = useCustomGroups();
    const allGroups = useAllGroups();
    const mine = useMemo(() => visible.filter((t) => isMine(t, account)), [visible, account]);
    const myGroups = useMemo(() => groups.filter((g) => isMine(g, account)), [groups, account]);
    const [modalTab, setModalTab] = useState<UploadModalTab | null>(null);
    const [editing, setEditing] = useState<CustomTopicDoc | null>(null);
    const [note, setNote] = useState("");

    const count = (s: string) => mine.filter((t) => (t.status ?? "approved") === s).length;

    async function remove(t: CustomTopicDoc) {
        if (!confirm(`¿Borrar "${t.name}" y todas sus preguntas?`)) return;
        try {
            await deleteCustomTopic(t.id);
            setNote(`🗑 "${t.name}" borrado`);
        } catch (e) {
            const exp = explainFirebaseError(e);
            setNote(`❌ ${exp.title}: ${exp.cause}`);
        }
    }

    return (
        <div className="min-h-screen bg-[#2a3698] text-white p-4 sm:p-8">
            <div className="max-w-5xl mx-auto flex flex-col gap-5">
                <PanelHeader account={account} title="Panel docente">
                    <button className={smallButton} onClick={onHome}>
                        🏠 Inicio
                    </button>
                    {account.isAdmin && (
                        <button className={smallButton} onClick={onAdmin}>
                            🛡️ Administración
                        </button>
                    )}
                </PanelHeader>

                <section className="grid sm:grid-cols-3 gap-3">
                    <button className={bigButton} onClick={onHost}>
                        🎮 Crear sala de juego
                    </button>
                    <button className={bigButton} onClick={() => setModalTab("json")}>
                        📥 Subir tema (JSON)
                    </button>
                    <button className={bigButton} onClick={() => setModalTab("categorias")}>
                        🏷️ Mis categorías ({myGroups.length})
                    </button>
                </section>

                {!account.autoApprove && !account.isAdmin && (
                    <p className="bg-yellow-300/15 border border-yellow-300/40 rounded-lg px-4 py-2 text-sm">
                        ⏳ Tus temas nuevos y tus cambios quedan <b>pendientes</b> hasta que el administrador los apruebe. Mientras tanto
                        solo tú los ves y puedes jugarlos para probarlos.
                    </p>
                )}

                <section className={panelCard}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
                        <h2 className="text-xl font-bold">📚 Mis temas ({mine.length})</h2>
                        <p className="text-sm opacity-80">
                            ✅ {count("approved")} · ⏳ {count("pending")} · ❌ {count("rejected")}
                        </p>
                    </div>
                    {mine.length === 0 ? (
                        <p className="opacity-70 text-sm">Todavía no tienes temas. Sube un JSON o duplica un tema oficial desde 📥.</p>
                    ) : (
                        <ul className="space-y-1.5">
                            {mine.map((t) => (
                                <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 bg-white/10 rounded-lg px-3 py-2 text-sm">
                                    <span className="min-w-0">
                                        <b>{t.name}</b>{" "}
                                        <span className="opacity-70">· {allGroups.find((g) => g.id === t.group)?.name ?? t.group}</span>
                                        {t.status === "rejected" && t.rejectReason && (
                                            <span className="block text-xs text-red-200">Motivo del rechazo: {t.rejectReason}</span>
                                        )}
                                    </span>
                                    <span className="flex items-center gap-2">
                                        <StatusBadge doc={t} />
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
                    )}
                    {note && <p className="text-sm text-yellow-300 mt-2">{note}</p>}
                </section>
            </div>

            <Suspense fallback={null}>
                {modalTab && (
                    <UploadTopicModal
                        initialTab={modalTab}
                        onClose={() => setModalTab(null)}
                        onEditTopic={(t) => {
                            setModalTab(null);
                            setEditing(t);
                        }}
                    />
                )}
                {editing && <TopicEditorModal topic={editing} onClose={() => setEditing(null)} onSaved={(t) => setEditing(t)} />}
            </Suspense>
        </div>
    );
}
