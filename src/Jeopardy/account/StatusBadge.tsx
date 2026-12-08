import type { ReviewFields } from "./ownership";

const STYLES = {
    approved: { label: "✅ Aprobado", cls: "bg-green-400/25 text-green-100" },
    pending: { label: "⏳ Pendiente", cls: "bg-yellow-300/25 text-yellow-100" },
    rejected: { label: "❌ Rechazado", cls: "bg-red-400/30 text-red-100" },
} as const;

// Review status of a custom topic/category (content from before accounts counts as approved)
export default function StatusBadge({ doc, showOwner = false }: { doc: ReviewFields; showOwner?: boolean }) {
    const s = STYLES[doc.status ?? "approved"];
    return (
        <span className="inline-flex items-center gap-1.5 shrink-0">
            <span
                className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${s.cls}`}
                title={doc.status === "rejected" && doc.rejectReason ? `Motivo: ${doc.rejectReason}` : undefined}
            >
                {s.label}
            </span>
            {showOwner && <span className="text-[11px] opacity-70 truncate max-w-32">👤 {doc.ownerName ?? "sin dueño"}</span>}
        </span>
    );
}
