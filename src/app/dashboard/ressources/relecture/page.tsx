"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Check, SkipForward, X } from "lucide-react";
import { api, classLabel, TYPE_LABELS } from "@/lib/api";
import { BubbleButton } from "@/components/ui/Bubble";
import { Empty, PageHeader, PdfFrame, Segmented, Skeleton } from "@/components/ui/kit";

type Issue = { severity: string; area: string; message: string };
type Row = { _id: string; title: string; type: string; classLevel: string; subjectCode: string; contentVersion: number; aiReview?: { score?: number; issues?: Issue[] } };
type Part = "fiche" | "evaluation" | "corrige";

/**
 * Relecture en série : les fiches « à relire » s'affichent l'une après l'autre, PDF à gauche, décision à droite.
 * Valider reste possible seulement après l'affichage du PDF de la version en cours (même règle qu'à l'unité).
 * Raccourcis : V valider · R refuser · S ou → passer.
 */
function SeriesInner() {
  const params = useSearchParams();
  const qc = useQueryClient();
  const classLevel = params.get("classLevel") ?? "";
  const subjectCode = params.get("subjectCode") ?? "";
  const [done, setDone] = useState({ approved: 0, rejected: 0, skipped: 0 });
  /** Fiches traitées pendant cette séance : validées / refusées (retirées de la file) et passées (gardées pour la fin). */
  const [decided, setDecided] = useState<Set<string>>(new Set());
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [pageN, setPageN] = useState(1);
  const [round, setRound] = useState(0);
  const [seen, setSeen] = useState<string | null>(null);
  const [part, setPart] = useState<Part>("fiche");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ["series-review", classLevel, subjectCode, pageN, round],
    queryFn: () =>
      api<{ items: Row[]; total: number }>(
        `admin/resources?${new URLSearchParams({ status: "HUMAN_REVIEW", limit: "100", page: String(pageN), ...(classLevel ? { classLevel } : {}), ...(subjectCode ? { subjectCode } : {}) })}`
      ),
  });
  const queue = (data?.items ?? []).filter((r) => !decided.has(r._id) && !skipped.has(r._id));
  const total = data ? data.total - data.items.filter((r) => decided.has(r._id)).length : null;
  const loading = isLoading;

  const current = queue[0];
  const next = (skip = false) => {
    setSeen(null);
    setPart("fiche");
    setComment("");
    // Fin de la page chargée : page suivante si tout le reste a été passé, sinon nouvelle lecture de la file.
    if (queue.length <= 1 && data?.items.length) {
      const allSkipped = data.items.every((r) => decided.has(r._id) || skipped.has(r._id) || (skip && r._id === current?._id));
      if (allSkipped && data.items.some((r) => skipped.has(r._id) || (skip && r._id === current?._id))) setPageN((p) => p + 1);
      else setRound((r) => r + 1);
    }
  };

  async function decide(to: "APPROVED" | "REJECTED") {
    if (!current || busy) return;
    if (to === "APPROVED" && seen !== current._id) return void toast.error("Affiche d’abord le PDF de cette fiche");
    setBusy(true);
    try {
      await api(`admin/resources/${current._id}/transition`, { method: "POST", body: { to, ...(comment.trim() ? { comment: comment.trim() } : {}) } });
      setDone((d) => (to === "APPROVED" ? { ...d, approved: d.approved + 1 } : { ...d, rejected: d.rejected + 1 }));
      setDecided((s) => new Set(s).add(current._id));
      qc.invalidateQueries({ queryKey: ["resources"] });
      next();
    } catch (e) {
      // Contrôles bloquants (corrigé manquant, source absente…) : la fiche reste affichée, à refuser ou passer.
      toast.error((e as Error).message, { duration: 8000 });
    } finally {
      setBusy(false);
    }
  }
  function skip() {
    if (!current) return;
    setSkipped((s) => new Set(s).add(current._id));
    setDone((d) => ({ ...d, skipped: d.skipped + 1 }));
    next(true);
  }

  // Raccourcis clavier (sauf pendant la saisie d'un commentaire).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "v") void decide("APPROVED");
      else if (k === "r") void decide("REJECTED");
      else if (k === "s" || e.key === "ArrowRight") skip();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const issues = useMemo(() => (current?.aiReview?.issues ?? []).slice().sort((a, b) => (a.severity === "error" ? -1 : 1) - (b.severity === "error" ? -1 : 1)), [current]);
  const pdfUrl = current ? `/api/proxy/admin/resources/${current._id}/pdf?version=${current.contentVersion}&part=${part}` : "";
  const back = `/dashboard/ressources?status=HUMAN_REVIEW${classLevel ? `&classLevel=${classLevel}` : ""}${subjectCode ? `&subjectCode=${subjectCode}` : ""}`;
  const scope = [classLevel && classLabel(classLevel), subjectCode].filter(Boolean).join(" · ");

  return (
    <>
      <Link href={back} className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-ink">
        <ArrowLeft size={15} /> Ressources
      </Link>
      <PageHeader
        eyebrow={`Relecture en série${scope ? ` · ${scope}` : ""}`}
        title={total === null ? "…" : `${total} fiche${total > 1 ? "s" : ""} à relire`}
        actions={<span className="text-[13px] text-muted">{done.approved} validée(s) · {done.rejected} refusée(s) · {done.skipped} passée(s)</span>}
      />

      {loading && !current ? (
        <div className="grid gap-5 xl:grid-cols-[1fr_380px]"><Skeleton className="h-[70vh]" /><Skeleton className="h-64" /></div>
      ) : !current ? (
        <Empty title="Tout est relu">Plus aucune fiche à relire avec ces filtres.</Empty>
      ) : (
        <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
          <div className="min-w-0 space-y-3">
            <Segmented
              value={part}
              onChange={(p) => setPart(p as Part)}
              options={[
                { value: "fiche", label: "Fiche" },
                { value: "evaluation", label: "Épreuve" },
                { value: "corrige", label: "Corrigé" },
              ]}
            />
            <PdfFrame key={pdfUrl} src={pdfUrl} title={current.title} onShown={() => setSeen(current._id)} />
          </div>

          <aside className="card h-fit space-y-4 p-5 xl:sticky xl:top-6">
            <div>
              <p className="text-[12px] text-muted">{TYPE_LABELS[current.type] ?? current.type} · {classLabel(current.classLevel)} · {current.subjectCode}</p>
              <h2 className="mt-1 text-[16px] font-semibold leading-snug text-ink">{current.title}</h2>
              {current.aiReview?.score !== undefined && <p className="mt-1 text-[13px] text-muted">Relecture IA : {current.aiReview.score}/100</p>}
            </div>
            {issues.length > 0 && (
              <ul className="max-h-[34vh] space-y-1.5 overflow-auto text-[13px]">
                {issues.map((i, k) => (
                  <li key={k} className={i.severity === "error" ? "text-[var(--red)]" : "text-muted"}>
                    <b className="font-semibold">{i.area}</b> — {i.message}
                  </li>
                ))}
              </ul>
            )}
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={2}
              placeholder="Commentaire (facultatif, utile en cas de refus)"
              className="w-full rounded-xl bg-[var(--surface-2)] px-3 py-2 text-[13.5px] shadow-[0_0_0_1px_var(--line)] outline-none"
            />
            <div className="grid grid-cols-3 gap-2">
              <BubbleButton tone="green" disabled={busy || seen !== current._id} onClick={() => decide("APPROVED")} title="V">
                <Check size={16} /> Valider
              </BubbleButton>
              <BubbleButton tone="red" disabled={busy} onClick={() => decide("REJECTED")} title="R">
                <X size={16} /> Refuser
              </BubbleButton>
              <BubbleButton disabled={busy} onClick={skip} title="S">
                <SkipForward size={16} /> Passer
              </BubbleButton>
            </div>
            <p className="text-[12px] text-faint">V valider · R refuser · S passer</p>
          </aside>
        </div>
      )}
    </>
  );
}

export default function SeriesReview() {
  return (
    <Suspense>
      <SeriesInner />
    </Suspense>
  );
}
