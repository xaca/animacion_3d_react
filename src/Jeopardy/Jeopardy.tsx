import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import LocalGame from "./LocalGame";
import HomeScreen from "./multiplayer/HomeScreen";
import HostGame from "./multiplayer/HostGame";
import JoinScreen from "./multiplayer/JoinScreen";
import PlayerGame from "./multiplayer/PlayerGame";
import { localDebug } from "./multiplayer/debug";
import TeacherGate from "./account/TeacherGate";
import { signOutUser } from "./account/session";
import { createRoom } from "./multiplayer/roomService";
import { Message } from "./multiplayer/ui";

// Per-device debug window (?debug=1, fallback for the teacher's console): downloaded only then
const DebugPanel = lazy(() => import("./multiplayer/DebugPanel"));
// Teacher/admin dashboards: never downloaded by the players' phones
const TeacherPanel = lazy(() => import("./account/TeacherPanel"));
const AdminPanel = lazy(() => import("./account/AdminPanel"));

// Each screen has its own URL:
//   /             home (choose a mode)
//   /local        one-screen game
//   /join         join form (/join?code=ABCD from the QR prefills the code)
//   /host         creates a room and goes to its setup (teacher login required)
//   /host/ABCD    host view of room ABCD (teacher login required)
//   /play/ABCD    player view of room ABCD
//   /panel        teacher dashboard (my topics, uploads, categories)
//   /admin        admin dashboard (review, teachers, invitations, content, rooms)
//   /invite       landing page of an invitation link (/invite?email=…)
type View =
    | { kind: "home" }
    | { kind: "local" }
    | { kind: "join"; code: string }
    | { kind: "host-new" }
    | { kind: "host"; code: string }
    | { kind: "player"; code: string; playerId: string | null }
    | { kind: "panel" }
    | { kind: "admin" }
    | { kind: "invite"; email: string };

// sessionStorage is per tab, so each tab can be a different player and survives a refresh
const playerKey = (code: string) => `jeopardy-player:${code}`;

function readPlayerId(code: string): string | null {
    try {
        return sessionStorage.getItem(playerKey(code));
    } catch {
        return null;
    }
}

function viewFromPath(url: string): View {
    const [path, query = ""] = url.split("?");
    const [, first, code] = path.split("/");
    if (first === "local") return { kind: "local" };
    if (first === "join") return { kind: "join", code: (new URLSearchParams(query).get("code") ?? "").toUpperCase() };
    if (first === "host") return code ? { kind: "host", code: code.toUpperCase() } : { kind: "host-new" };
    if (first === "play" && code) return { kind: "player", code: code.toUpperCase(), playerId: readPlayerId(code.toUpperCase()) };
    if (first === "panel") return { kind: "panel" };
    if (first === "admin") return { kind: "admin" };
    if (first === "invite") return { kind: "invite", email: (new URLSearchParams(query).get("email") ?? "").trim().toLowerCase() };
    return { kind: "home" };
}

export default function Jeopardy() {
    const screen = <Screens />;
    if (!localDebug) return screen;
    return (
        <>
            {screen}
            <Suspense fallback={null}>
                <DebugPanel />
            </Suspense>
        </>
    );
}

function Screens(): ReactNode {
    const [view, setView] = useState<View>(() => viewFromPath(location.pathname + location.search));

    // Browser back/forward buttons
    useEffect(() => {
        const onPop = () => setView(viewFromPath(location.pathname + location.search));
        addEventListener("popstate", onPop);
        return () => removeEventListener("popstate", onPop);
    }, []);

    // The tab's title says where you are, handy with several test tabs open
    useEffect(() => {
        const base = "Quizzing with Friends 🎓";
        document.title = view.kind === "host" || view.kind === "player" ? `Sala ${view.code} · ${base}` : base;
    }, [view]);

    function go(path: string, replace = false) {
        if (replace) history.replaceState(null, "", path);
        else history.pushState(null, "", path);
        setView(viewFromPath(path));
    }

    const goHome = () => go("/");

    function joined(code: string, playerId: string) {
        try {
            sessionStorage.setItem(playerKey(code), playerId);
        } catch {
            // ignore unavailable storage
        }
        go(`/play/${code}`);
    }

    function logout() {
        void signOutUser();
    }

    const loading = <Message text="Cargando…" />;

    switch (view.kind) {
        case "home":
            return <HomeScreen onHost={() => go("/host")} onJoin={() => go("/join")} onPanel={() => go("/panel")} />;
        case "local":
            return <LocalGame />;
        case "join":
            return <JoinScreen initialCode={view.code} onBack={goHome} onJoined={joined} />;
        case "host-new":
            // replace: the back button must not land on /host and create another room
            return <TeacherGate onBack={goHome}>{() => <NewRoom onCreated={(code) => go(`/host/${code}`, true)} onFailed={goHome} />}</TeacherGate>;
        case "host":
            // replace: "New room" swaps rooms; back must not return to the deleted one
            return (
                <TeacherGate onBack={goHome}>
                    {() => (
                        <HostGame key={view.code} code={view.code} onExit={goHome} onLogout={logout} onNewRoom={(code) => go(`/host/${code}`, true)} />
                    )}
                </TeacherGate>
            );
        case "panel":
            return (
                <TeacherGate onBack={goHome}>
                    {(account) => (
                        <Suspense fallback={loading}>
                            <TeacherPanel account={account} onHost={() => go("/host")} onAdmin={() => go("/admin")} onHome={goHome} />
                        </Suspense>
                    )}
                </TeacherGate>
            );
        case "admin":
            return (
                <TeacherGate onBack={goHome} requireAdmin>
                    {(account) => (
                        <Suspense fallback={loading}>
                            <AdminPanel account={account} onPanel={() => go("/panel")} onHome={goHome} />
                        </Suspense>
                    )}
                </TeacherGate>
            );
        case "invite":
            // Signing in with the invited Google account accepts the invitation (session.ts); then the panel
            return (
                <TeacherGate onBack={goHome} invitedEmail={view.email || undefined}>
                    {() => <Redirect to={() => go("/panel", true)} />}
                </TeacherGate>
            );
        case "player": {
            // Opening /play/CODE without having joined from this tab: send them to the join form
            if (!view.playerId) return <JoinScreen initialCode={view.code} onBack={goHome} onJoined={joined} />;
            // Leaving (or losing) a game lands back on the join form with the code ready
            const backToJoin = () => go(`/join?code=${view.code}`);
            return <PlayerGame key={view.code} code={view.code} playerId={view.playerId} onExit={backToJoin} />;
        }
    }
}

function NewRoom({ onCreated, onFailed }: { onCreated: (code: string) => void; onFailed: () => void }) {
    // Ref so React StrictMode's double effect in dev doesn't create two rooms
    const started = useRef(false);
    useEffect(() => {
        if (started.current) return;
        started.current = true;
        createRoom().then(onCreated, (error) => {
            console.error("Could not create a room", error);
            alert("Could not create a room. Check your connection and try again.");
            onFailed();
        });
    }, [onCreated, onFailed]);
    return <Message text="Creating your room…" />;
}

// Runs a navigation once after render (the invitation link lands on the panel once signed in)
function Redirect({ to }: { to: () => void }) {
    const done = useRef(false);
    useEffect(() => {
        if (done.current) return;
        done.current = true;
        to();
    }, [to]);
    return <Message text="Cargando…" />;
}
