import { useEffect, useState, type ReactNode } from "react";
import { linkButton, primaryButton, Screen } from "../multiplayer/ui";
import { signInWithGoogle, signOutUser, startSession, useSession, type Account } from "./session";

type Props = {
    children: (account: Account) => ReactNode;
    onBack: () => void;
    invitedEmail?: string; // from an invitation link: shown as a hint on the login screen
    requireAdmin?: boolean;
};

// Everything a teacher does (host a game, upload content, panels) sits behind this gate:
// Google login → an active account (from an invitation) → the screen.
export default function TeacherGate({ children, onBack, invitedEmail, requireAdmin = false }: Props) {
    useEffect(startSession, []);
    const session = useSession();

    if (session.kind === "loading") {
        return (
            <Screen>
                <p className="text-2xl font-bold animate-pulse">Cargando cuenta…</p>
            </Screen>
        );
    }
    if (session.kind === "signed-out") return <LoginScreen onBack={onBack} invitedEmail={invitedEmail} />;
    if (session.kind === "no-access") return <NoAccessScreen session={session} onBack={onBack} invitedEmail={invitedEmail} />;
    if (requireAdmin && !session.account.isAdmin) {
        return (
            <Screen>
                <h1 className="text-3xl font-bold">Solo para administradores</h1>
                <p className="opacity-80 max-w-md">Tu cuenta ({session.account.email}) es de docente.</p>
                <button className={primaryButton} onClick={onBack}>
                    Volver
                </button>
            </Screen>
        );
    }
    return <>{children(session.account)}</>;
}

export function LoginScreen({ onBack, invitedEmail }: { onBack: () => void; invitedEmail?: string }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    async function login() {
        setBusy(true);
        setError("");
        try {
            await signInWithGoogle();
        } catch (e) {
            console.error("Google sign-in failed", e);
            const code = (e as { code?: string }).code ?? "";
            setError(
                code === "auth/unauthorized-domain"
                    ? "Este dominio no está autorizado en Firebase (Authentication → Settings → Authorized domains)."
                    : code === "auth/operation-not-allowed"
                      ? "El inicio de sesión con Google no está activado en Firebase (Authentication → Sign-in method)."
                      : `No se pudo iniciar sesión (${code || String(e)}).`
            );
        } finally {
            setBusy(false);
        }
    }

    return (
        <Screen>
            <h1 className="text-4xl font-bold">Acceso docente</h1>
            {invitedEmail ? (
                <p className="opacity-90 max-w-md">
                    Te invitaron como docente. Inicia sesión con la cuenta de Google <b className="text-yellow-300">{invitedEmail}</b>.
                </p>
            ) : (
                <p className="opacity-80 max-w-md">Inicia sesión con la cuenta de Google con la que te invitaron.</p>
            )}
            <button className={`${primaryButton} flex items-center gap-3`} onClick={login} disabled={busy}>
                <span className="bg-white rounded-full w-8 h-8 grid place-items-center text-xl font-black text-[#4285f4]">G</span>
                {busy ? "Abriendo Google…" : "Iniciar sesión con Google"}
            </button>
            {error && <p className="text-yellow-300 font-bold max-w-md">{error}</p>}
            <button className={linkButton} onClick={onBack}>
                Volver
            </button>
        </Screen>
    );
}

function NoAccessScreen({
    session,
    onBack,
    invitedEmail,
}: {
    session: { uid: string; email: string; reason: string; detail?: string };
    onBack: () => void;
    invitedEmail?: string;
}) {
    const [copied, setCopied] = useState(false);
    const wrongAccount = invitedEmail && invitedEmail.toLowerCase() !== session.email.toLowerCase();
    const message =
        session.reason === "disabled"
            ? "Tu cuenta de docente está desactivada. Habla con el administrador."
            : session.reason === "revoked"
              ? "La invitación para este correo fue cancelada. Habla con el administrador."
              : session.reason === "error"
                ? `No se pudo cargar la cuenta. ${session.detail ?? ""}`
                : "Este correo no tiene una invitación de docente.";

    async function copyUid() {
        await navigator.clipboard.writeText(session.uid).catch(() => {});
        setCopied(true);
    }

    return (
        <Screen>
            <h1 className="text-3xl font-bold">Sin acceso</h1>
            <p className="max-w-md">
                Entraste como <b>{session.email || "(sin correo)"}</b>. {message}
            </p>
            {wrongAccount && (
                <p className="max-w-md text-yellow-300 font-bold">
                    La invitación es para {invitedEmail}. Cierra sesión y entra con esa cuenta de Google.
                </p>
            )}
            <div className="bg-white/10 rounded-lg px-4 py-3 max-w-md text-sm">
                <p className="opacity-80">¿Eres el administrador? Crea en Firebase Console el documento</p>
                <code className="block my-1 font-mono text-yellow-200 break-all">admins/{session.uid}</code>
                <button className="underline cursor-pointer" onClick={copyUid}>
                    {copied ? "✅ UID copiado" : "📋 Copiar mi UID"}
                </button>
            </div>
            <button className={primaryButton} onClick={() => void signOutUser()}>
                Cerrar sesión
            </button>
            <button className={linkButton} onClick={onBack}>
                Volver
            </button>
        </Screen>
    );
}
