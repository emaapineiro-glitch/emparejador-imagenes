'use client';

import { useState, useCallback } from 'react';
import { FileImage, Link2, CheckCircle, Loader2, Upload, AlertCircle, Calendar, Package, Receipt, FolderDown } from 'lucide-react';

// ── Tipos ────────────────────────────────────────────────────────────────────

interface ImageFile {
  file: File;
  preview: string;
  name: string;
}

interface Analisis {
  fecha: string | null;
  fechaTexto: string | null;
  items: string[];
  monto: string | null;
  paciente: string | null;
  medico: string | null;
  descripcion: string;
}

interface ProcessedImage {
  name: string;
  preview: string;
  analisis: Analisis | null;
  status: 'processing' | 'done' | 'error';
  tipo: 'receta' | 'ticket';
}

interface TicketMatch {
  ticket: ProcessedImage;
  score: number;
  razonFecha: string;
  razonContenido: string;
  diasDiferencia: number;
}

/** Un grupo = 1 receta + N tickets que le pertenecen */
interface Grupo {
  receta: ProcessedImage;
  tickets: TicketMatch[];       // ordenados por score desc
  scorePromedio: number;
  itemsPendientes: string[];    // medicamentos de la receta no encontrados en ningún ticket
}

// ── Utilidades de fecha ──────────────────────────────────────────────────────

function parseDate(str: string | null): Date | null {
  if (!str) return null;
  const d = new Date(str + 'T12:00:00');
  return isNaN(d.getTime()) ? null : d;
}

function diffDias(a: Date | null, b: Date | null): number {
  if (!a || !b) return 9999;
  return Math.abs(Math.round((a.getTime() - b.getTime()) / 86400000));
}

// ── Similitud de contenido ───────────────────────────────────────────────────

function normItem(s: string) {
  return s.toLowerCase().replace(/[^a-záéíóúñ0-9]/gi, ' ').trim();
}

function itemSimilarity(a: string, b: string): number {
  const wa = normItem(a).split(/\s+/).filter(w => w.length >= 3);
  const wb = normItem(b).split(/\s+/).filter(w => w.length >= 3);
  if (!wa.length || !wb.length) return 0;
  let matches = 0;
  for (const w of wa) {
    if (wb.some(x => x.includes(w) || w.includes(x))) matches++;
  }
  return matches / Math.max(wa.length, wb.length);
}

function contentScore(receta: Analisis, ticket: Analisis): { score: number; razon: string } {
  // IMPORTANTE: el ticket puede tener solo ALGUNOS medicamentos de la receta
  // (compra parcial). Por eso medimos cuántos items del TICKET coinciden con
  // algún item de la receta — no cuántos de la receta están en el ticket.
  let total = 0;
  const razones: string[] = [];

  if (receta.items.length > 0 && ticket.items.length > 0) {
    const matchedTicketItems: string[] = [];
    for (const ti of ticket.items) {
      for (const ri of receta.items) {
        const sim = itemSimilarity(ti, ri);
        if (sim > 0.35) {
          if (!matchedTicketItems.includes(ti)) matchedTicketItems.push(ti);
          break;
        }
      }
    }
    if (matchedTicketItems.length > 0) {
      // Ratio: items del ticket que coinciden con la receta / total items del ticket
      // Así 1/1 = 100% aunque la receta tenga 10 medicamentos
      const ratio = matchedTicketItems.length / ticket.items.length;
      total += 45 * ratio;
      // Bonus si coincide al menos 1 item (compra parcial válida)
      total += 10;
      razones.push(`Compra parcial: ${matchedTicketItems.slice(0, 3).join(', ')}`);
    }
  }

  // Si el ticket no tiene items detectados pero la receta sí, no penalizar fuerte
  // (puede que el OCR no haya leído bien el ticket)
  if (receta.items.length > 0 && ticket.items.length === 0) {
    razones.push('Items del ticket no detectados');
  }

  if (receta.paciente && ticket.paciente) {
    const sim = itemSimilarity(receta.paciente, ticket.paciente);
    if (sim > 0.5) { total += 25; razones.push(`Paciente: ${receta.paciente}`); }
  }

  if (receta.monto && ticket.monto && receta.monto === ticket.monto) {
    total += 10; razones.push(`Monto: ${receta.monto}`);
  }

  if (receta.descripcion && ticket.descripcion) {
    const sim = itemSimilarity(receta.descripcion, ticket.descripcion);
    if (sim > 0.3) { total += 10 * sim; razones.push('Contenido relacionado'); }
  }

  return { score: Math.min(100, total), razon: razones.length > 0 ? razones.join(' · ') : 'Sin coincidencia de contenido' };
}

function calcularScorePar(
  receta: ProcessedImage,
  ticket: ProcessedImage
): TicketMatch {
  const ra = receta.analisis;
  const ta = ticket.analisis;
  const noData: TicketMatch = { ticket, score: 0, razonFecha: 'Sin datos', razonContenido: 'Sin datos', diasDiferencia: 9999 };
  if (!ra || !ta) return noData;

  const dr = parseDate(ra.fecha);
  const dt = parseDate(ta.fecha);
  const dias = diffDias(dr, dt);

  // La fecha es el criterio PRINCIPAL (vale hasta 65 pts)
  // El contenido es secundario porque el ticket puede ser una compra parcial
  let scoreFecha = 0, razonFecha = '';
  if (dias === 0)       { scoreFecha = 65; razonFecha = 'Misma fecha exacta'; }
  else if (dias <= 3)   { scoreFecha = 55; razonFecha = `${dias} día(s) de diferencia`; }
  else if (dias <= 7)   { scoreFecha = 40; razonFecha = `${dias} días de diferencia`; }
  else if (dias <= 15)  { scoreFecha = 22; razonFecha = `${dias} días de diferencia`; }
  else if (dias <= 30)  { scoreFecha = 8;  razonFecha = `${dias} días de diferencia`; }
  else { scoreFecha = 0; razonFecha = ra.fecha && ta.fecha ? `Fechas muy lejanas (${dias} días)` : 'Fecha no detectada'; }

  const { score: sc, razon: razonContenido } = contentScore(ra, ta);

  return { ticket, score: scoreFecha + sc, razonFecha, razonContenido, diasDiferencia: dias };
}

// ── Detección de duplicados ──────────────────────────────────────────────────

async function hashFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const hashBuf = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

interface DuplicadoGrupo {
  hash: string;
  archivos: ImageFile[];
  tipo: 'receta' | 'ticket';
}

async function detectarDuplicados(
  recetas: ImageFile[],
  tickets: ImageFile[]
): Promise<{ unicos: { recetas: ImageFile[]; tickets: ImageFile[] }; duplicados: DuplicadoGrupo[] }> {
  const duplicados: DuplicadoGrupo[] = [];

  const procesarGrupo = async (files: ImageFile[], tipo: 'receta' | 'ticket') => {
    const hashMap = new Map<string, ImageFile[]>();
    for (const f of files) {
      const h = await hashFile(f.file);
      if (!hashMap.has(h)) hashMap.set(h, []);
      hashMap.get(h)!.push(f);
    }
    const unicos: ImageFile[] = [];
    for (const [hash, grupo] of hashMap) {
      if (grupo.length > 1) {
        duplicados.push({ hash, archivos: grupo, tipo });
        unicos.push(grupo[0]); // conservar solo el primero para procesar
      } else {
        unicos.push(grupo[0]);
      }
    }
    return unicos;
  };

  const recetasUnicas = await procesarGrupo(recetas, 'receta');
  const ticketsUnicos = await procesarGrupo(tickets, 'ticket');

  return { unicos: { recetas: recetasUnicas, tickets: ticketsUnicos }, duplicados };
}

// ── Algoritmo principal: 1 receta → N tickets ────────────────────────────────
// Reglas:
//  - Un ticket solo puede pertenecer a UNA receta (se lo lleva la que tenga mayor score con él)
//  - Se incluye un ticket en un grupo si su score ≥ UMBRAL
//  - Si ningún ticket supera el umbral para una receta → receta sin par

const UMBRAL = 15;   // score mínimo para considerar que un ticket pertenece a una receta

function emparejar(
  recetas: ProcessedImage[],
  tickets: ProcessedImage[]
): { grupos: Grupo[]; sinParRecetas: ProcessedImage[]; sinParTickets: ProcessedImage[] } {

  // Paso 1: calcular todos los scores (receta × ticket)
  const matriz: TicketMatch[][] = recetas.map(r => tickets.map(t => calcularScorePar(r, t)));

  // Paso 2: asignar cada ticket a su mejor receta (si supera umbral)
  // ticketOwner[ti] = índice de la receta ganadora
  const ticketOwner: (number | null)[] = tickets.map((_, ti) => {
    let bestScore = UMBRAL - 1;
    let bestRi: number | null = null;
    for (let ri = 0; ri < recetas.length; ri++) {
      if (matriz[ri][ti].score > bestScore) {
        bestScore = matriz[ri][ti].score;
        bestRi = ri;
      }
    }
    return bestRi;
  });

  // Paso 3: armar grupos
  const grupos: Grupo[] = [];
  const usedTickets = new Set<number>();

  for (let ri = 0; ri < recetas.length; ri++) {
    const ticketsDelGrupo: TicketMatch[] = [];
    for (let ti = 0; ti < tickets.length; ti++) {
      if (ticketOwner[ti] === ri) {
        ticketsDelGrupo.push(matriz[ri][ti]);
        usedTickets.add(ti);
      }
    }
    ticketsDelGrupo.sort((a, b) => b.score - a.score);
    const scorePromedio = ticketsDelGrupo.length
      ? ticketsDelGrupo.reduce((s, t) => s + t.score, 0) / ticketsDelGrupo.length
      : 0;

    // Calcular qué medicamentos de la receta NO aparecen en ningún ticket
    const itemsReceta = recetas[ri].analisis?.items ?? [];
    const todosItemsTickets = ticketsDelGrupo.flatMap(tm => tm.ticket.analisis?.items ?? []);
    const itemsPendientes = itemsReceta.filter(ri2 =>
      !todosItemsTickets.some(ti => itemSimilarity(ri2, ti) > 0.35)
    );

    grupos.push({ receta: recetas[ri], tickets: ticketsDelGrupo, scorePromedio, itemsPendientes });
  }

  // Ordenar grupos: primero los que tienen tickets, luego por score
  grupos.sort((a, b) => {
    if (a.tickets.length === 0 && b.tickets.length > 0) return 1;
    if (a.tickets.length > 0 && b.tickets.length === 0) return -1;
    return b.scorePromedio - a.scorePromedio;
  });

  const sinParRecetas = grupos.filter(g => g.tickets.length === 0).map(g => g.receta);
  const gruposConTickets = grupos.filter(g => g.tickets.length > 0);
  const sinParTickets = tickets.filter((_, ti) => !usedTickets.has(ti));

  return { grupos: gruposConTickets, sinParRecetas, sinParTickets };
}

// ── Componentes ──────────────────────────────────────────────────────────────

function ScoreBadge({ score }: { score: number }) {
  const [bg, label] =
    score >= 70 ? ['bg-emerald-500', 'Alta confianza'] :
    score >= 40 ? ['bg-amber-500',   'Media confianza'] :
                  ['bg-red-500',     'Baja confianza'];
  return <span className={`${bg} text-white text-xs font-bold px-2 py-1 rounded-full`}>{label} ({Math.round(score)}%)</span>;
}

function DocCard({ doc, label }: { doc: ProcessedImage; label: string }) {
  return (
    <div className="bg-slate-700/50 rounded-xl p-3">
      <p className="text-xs text-slate-400 mb-2 font-medium">{label}</p>
      {doc.preview
        ? <img src={doc.preview} alt={doc.name} className="w-full h-36 object-cover rounded-lg mb-2" /> // eslint-disable-line @next/next/no-img-element
        : <div className="w-full h-36 bg-slate-700 rounded-lg flex flex-col items-center justify-center gap-2 mb-2">
            <span className="text-4xl">📄</span>
            <span className="text-xs text-slate-400 truncate px-2">{doc.name}</span>
          </div>
      }
      {doc.analisis && (
        <div className="text-xs space-y-0.5">
          {doc.analisis.fechaTexto && <p>📅 <span className="text-slate-300">{doc.analisis.fechaTexto}</span></p>}
          {doc.analisis.items.length > 0 && <p>💊 <span className="text-slate-300">{doc.analisis.items.slice(0, 3).join(', ')}</span></p>}
          {doc.analisis.paciente && <p>👤 <span className="text-slate-300">{doc.analisis.paciente}</span></p>}
          {doc.analisis.monto && <p>💰 <span className="text-slate-300">{doc.analisis.monto}</span></p>}
          <p className="text-slate-500 italic mt-1">{doc.analisis.descripcion}</p>
        </div>
      )}
    </div>
  );
}

// ── Página principal ─────────────────────────────────────────────────────────

export default function Home() {
  const [recetas, setRecetas]     = useState<ImageFile[]>([]);
  const [tickets, setTickets]     = useState<ImageFile[]>([]);
  const [grupos, setGrupos]       = useState<Grupo[]>([]);
  const [sinParR, setSinParR]     = useState<ProcessedImage[]>([]);
  const [sinParT, setSinParT]     = useState<ProcessedImage[]>([]);
  const [duplicados, setDuplicados] = useState<DuplicadoGrupo[]>([]);
  const [processing, setProcessing] = useState(false);
  const [status, setStatus]       = useState('');
  const [done, setDone]           = useState(false);
  const [apiKey, setApiKey]       = useState('');

  const handleDrop = useCallback((e: React.DragEvent, type: 'receta' | 'ticket') => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/') || (type === 'receta' && f.type === 'application/pdf'));
    const mapped: ImageFile[] = files.map(f => ({ file: f, preview: f.type === 'application/pdf' ? '' : URL.createObjectURL(f), name: f.name }));
    if (type === 'receta') setRecetas(prev => [...prev, ...mapped]);
    else setTickets(prev => [...prev, ...mapped]);
  }, []);

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>, type: 'receta' | 'ticket') => {
    const files = Array.from(e.target.files || []).filter(f => f.type.startsWith('image/') || f.type === 'application/pdf');
    const mapped: ImageFile[] = files.map(f => ({ file: f, preview: f.type === 'application/pdf' ? '' : URL.createObjectURL(f), name: f.name }));
    if (type === 'receta') setRecetas(prev => [...prev, ...mapped]);
    else setTickets(prev => [...prev, ...mapped]);
  };

  const toBase64 = (file: File): Promise<{ base64: string; mediaType: string }> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        const [header, base64] = result.split(',');
        const mediaType = header.match(/:(.*?);/)?.[1] || 'image/jpeg';
        resolve({ base64, mediaType });
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  const analyzeImage = async (img: ImageFile, tipo: 'receta' | 'ticket'): Promise<ProcessedImage> => {
    try {
      const { base64, mediaType } = await toBase64(img.file);
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: base64, mediaType, tipo, apiKey }),
      });
      const json = await res.json();
      if (json.success) return { name: img.name, preview: img.preview, analisis: json.data, status: 'done', tipo };
      return { name: img.name, preview: img.preview, analisis: null, status: 'error', tipo };
    } catch {
      return { name: img.name, preview: img.preview, analisis: null, status: 'error', tipo };
    }
  };

  const procesarYEmparejar = async () => {
    if (recetas.length === 0 || tickets.length === 0) return;
    setProcessing(true); setDone(false); setGrupos([]); setSinParR([]); setSinParT([]); setDuplicados([]);

    setStatus('Detectando archivos duplicados...');
    const { unicos, duplicados: dups } = await detectarDuplicados(recetas, tickets);
    setDuplicados(dups);

    setStatus(`Analizando ${unicos.recetas.length} receta(s) con IA...`);
    const procRecetas = await Promise.all(unicos.recetas.map(r => analyzeImage(r, 'receta')));

    setStatus(`Analizando ${unicos.tickets.length} ticket(s) con IA...`);
    const procTickets = await Promise.all(unicos.tickets.map(t => analyzeImage(t, 'ticket')));

    setStatus('Calculando emparejamiento óptimo...');
    const { grupos: g, sinParRecetas, sinParTickets } = emparejar(procRecetas, procTickets);

    setGrupos(g); setSinParR(sinParRecetas); setSinParT(sinParTickets);
    setProcessing(false); setDone(true);
  };

  const reset = () => { setRecetas([]); setTickets([]); setGrupos([]); setSinParR([]); setSinParT([]); setDuplicados([]); setDone(false); };

  const descargarZip = async () => {
    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();

    const sanitize = (s: string) => s.replace(/[^a-zA-Z0-9áéíóúñÁÉÍÓÚÑ\-_. ]/g, '').trim().slice(0, 40);

    const fileToArrayBuffer = (file: File): Promise<ArrayBuffer> =>
      new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as ArrayBuffer); r.onerror = rej; r.readAsArrayBuffer(file); });

    const ext = (f: File) => f.name.includes('.') ? f.name.split('.').pop() : 'jpg';

    for (let gi = 0; gi < grupos.length; gi++) {
      const grupo = grupos[gi];
      const num = String(gi + 1).padStart(2, '0');
      const descripcion = sanitize(grupo.receta.analisis?.items?.[0] || grupo.receta.analisis?.descripcion || 'receta');
      const fecha = grupo.receta.analisis?.fechaTexto ? sanitize(grupo.receta.analisis.fechaTexto) : '';
      const carpeta = `Receta_${num}${descripcion ? ' - ' + descripcion : ''}${fecha ? ' - ' + fecha : ''}/`;

      // Receta
      const recetaFile = recetas.find(r => r.name === grupo.receta.name);
      if (recetaFile) {
        const buf = await fileToArrayBuffer(recetaFile.file);
        zip.file(`${carpeta}Receta_${num}.${ext(recetaFile.file)}`, buf);
      }

      // Tickets
      for (let ti = 0; ti < grupo.tickets.length; ti++) {
        const tm = grupo.tickets[ti];
        const tNum = String(ti + 1).padStart(2, '0');
        const ticketFile = tickets.find(t => t.name === tm.ticket.name);
        if (ticketFile) {
          const buf = await fileToArrayBuffer(ticketFile.file);
          zip.file(`${carpeta}Ticket_${num}-${tNum}.${ext(ticketFile.file)}`, buf);
        }
      }
    }

    // Sin par
    const sinParTodos = [...sinParR, ...sinParT];
    if (sinParTodos.length > 0) {
      for (let i = 0; i < sinParTodos.length; i++) {
        const doc = sinParTodos[i];
        const allFiles = [...recetas, ...tickets];
        const original = allFiles.find(f => f.name === doc.name);
        if (original) {
          const buf = await fileToArrayBuffer(original.file);
          const prefix = doc.tipo === 'receta' ? 'Receta' : 'Ticket';
          zip.file(`Sin_par/${prefix}_sin_par_${String(i + 1).padStart(2, '0')}.${ext(original.file)}`, buf);
        }
      }
    }

    // Duplicados
    for (let di = 0; di < duplicados.length; di++) {
      const dup = duplicados[di];
      const prefix = dup.tipo === 'receta' ? 'Receta' : 'Ticket';
      for (let fi = 0; fi < dup.archivos.length; fi++) {
        const f = dup.archivos[fi];
        const buf = await fileToArrayBuffer(f.file);
        zip.file(`Duplicados/${prefix}_dup_${String(di + 1).padStart(2, '0')}_copia${fi + 1}.${ext(f.file)}`, buf);
      }
    }

    const blob = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'emparejamiento.zip'; a.click();
    URL.revokeObjectURL(url);
  };

  const totalEmparejados = grupos.reduce((s, g) => s + g.tickets.length, 0);

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-900 to-slate-800 text-white p-6">
      <div className="max-w-5xl mx-auto">

        {/* Header */}
        <div className="text-center mb-8">
          <h1 className="text-4xl font-bold mb-2 flex items-center justify-center gap-3">
            <Link2 className="w-9 h-9 text-emerald-400" />
            Emparejador Inteligente
          </h1>
          <p className="text-slate-400">
            La IA analiza fecha <em>y contenido</em> — una receta puede tener <strong>múltiples tickets</strong>
          </p>
        </div>

        {/* API Key */}
        {!done && (
          <div className="bg-slate-800/70 rounded-2xl p-4 mb-6 border border-slate-700">
            <label className="block text-sm font-medium text-slate-300 mb-1">🔑 Clave API de Anthropic (Claude)</label>
            <input
              type="password"
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              placeholder="sk-ant-..."
              className="w-full bg-slate-700 border border-slate-600 rounded-xl px-4 py-2 text-sm focus:outline-none focus:border-emerald-500"
            />
            <p className="text-xs text-slate-500 mt-1">
              Conseguila en{' '}
              <a href="https://console.anthropic.com" target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:underline">console.anthropic.com</a>.
              {' '}No se guarda en ningún lado.
            </p>
          </div>
        )}

        {!done ? (
          <>
            {/* Zonas de carga */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
              {(['receta', 'ticket'] as const).map(type => {
                const items  = type === 'receta' ? recetas : tickets;
                const label  = type === 'receta' ? '🏥 Recetas' : '🧾 Tickets';
                const border = type === 'receta' ? 'border-emerald-500/50' : 'border-sky-500/50';
                const btn    = type === 'receta' ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-sky-600 hover:bg-sky-500';
                const icon   = type === 'receta' ? 'text-emerald-400' : 'text-sky-400';
                return (
                  <div key={type}
                    className={`border-2 border-dashed ${border} rounded-2xl p-6 bg-slate-800/50 transition-colors`}
                    onDrop={e => handleDrop(e, type)}
                    onDragOver={e => e.preventDefault()}
                  >
                    <div className="text-center mb-4">
                      <FileImage className={`w-10 h-10 mx-auto mb-2 ${icon}`} />
                      <h2 className="text-xl font-semibold">{label}</h2>
                      <p className="text-slate-400 text-sm">Arrastrá imágenes aquí o</p>
                    </div>
                    <label className={`flex items-center justify-center gap-2 cursor-pointer ${btn} transition-colors rounded-xl px-4 py-2 text-sm font-medium w-full`}>
                      <Upload className="w-4 h-4" />
                      Seleccionar archivos
                      <input type="file" multiple accept={type === 'receta' ? 'image/*,application/pdf' : 'image/*'} className="hidden" onChange={e => handleFileInput(e, type)} />
                    </label>
                    {items.length > 0 && (
                      <div className="mt-4 grid grid-cols-3 gap-2">
                        {items.map((img, i) => (
                          <div key={i} className="relative group">
                            {img.preview
                              ? <><img src={img.preview} alt={img.name} className="w-full h-20 object-cover rounded-lg" /></> // eslint-disable-line @next/next/no-img-element
                              : <div className="w-full h-20 bg-slate-700 rounded-lg flex flex-col items-center justify-center gap-1">
                                  <span className="text-2xl">📄</span>
                                  <span className="text-xs text-slate-400">PDF</span>
                                </div>
                            }
                            <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity rounded-lg flex items-end p-1">
                              <span className="text-xs truncate">{img.name}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    <p className="text-center text-slate-500 text-xs mt-3">{items.length} imagen{items.length !== 1 ? 'es' : ''}</p>
                  </div>
                );
              })}
            </div>

            {/* Botón */}
            <div className="text-center">
              <button
                onClick={procesarYEmparejar}
                disabled={processing || recetas.length === 0 || tickets.length === 0 || !apiKey}
                className="bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-600 disabled:cursor-not-allowed transition-colors px-10 py-4 rounded-2xl text-lg font-bold flex items-center gap-3 mx-auto"
              >
                {processing
                  ? <><Loader2 className="w-6 h-6 animate-spin" />{status}</>
                  : <><Link2 className="w-6 h-6" />Analizar y emparejar</>}
              </button>
              {!apiKey && <p className="text-amber-500 text-sm mt-2">⚠️ Ingresá tu clave API para continuar</p>}
            </div>
          </>
        ) : (
          <>
            {/* Resumen */}
            <div className="flex items-center justify-between flex-wrap gap-3 mb-6">
              <div className="flex gap-4 text-sm">
                <span className="bg-emerald-600/30 text-emerald-300 px-3 py-1 rounded-full">
                  ✅ {grupos.length} receta{grupos.length !== 1 ? 's' : ''} emparejada{grupos.length !== 1 ? 's' : ''}
                </span>
                <span className="bg-sky-600/30 text-sky-300 px-3 py-1 rounded-full">
                  🧾 {totalEmparejados} ticket{totalEmparejados !== 1 ? 's' : ''} asignado{totalEmparejados !== 1 ? 's' : ''}
                </span>
                {(sinParR.length + sinParT.length) > 0 && (
                  <span className="bg-amber-600/30 text-amber-300 px-3 py-1 rounded-full">
                    ⚠️ {sinParR.length + sinParT.length} sin par
                  </span>
                )}
                {duplicados.length > 0 && (
                  <span className="bg-purple-600/30 text-purple-300 px-3 py-1 rounded-full">
                    🔁 {duplicados.reduce((s, d) => s + d.archivos.length, 0)} duplicados
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button onClick={descargarZip} className="bg-emerald-600 hover:bg-emerald-500 transition-colors px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-2">
                  <FolderDown className="w-4 h-4" /> Descargar ZIP
                </button>
                <button onClick={reset} className="bg-slate-700 hover:bg-slate-600 transition-colors px-4 py-2 rounded-xl text-sm">
                  ↩ Nueva búsqueda
                </button>
              </div>
            </div>

            {/* Grupos */}
            <div className="space-y-6">
              {grupos.map((grupo, gi) => (
                <div key={gi} className="bg-slate-800 rounded-2xl p-5 border border-emerald-500/30">

                  {/* Cabecera del grupo */}
                  <div className="flex items-center gap-3 mb-4 flex-wrap">
                    <CheckCircle className="w-5 h-5 text-emerald-400 shrink-0" />
                    <span className="font-bold text-emerald-400">Receta #{gi + 1}</span>
                    <ScoreBadge score={grupo.scorePromedio} />
                    <span className="ml-auto text-xs text-slate-400 flex items-center gap-1">
                      <Receipt className="w-3 h-3" />
                      {grupo.tickets.length} ticket{grupo.tickets.length !== 1 ? 's' : ''}
                    </span>
                  </div>

                  {/* Alerta de medicamentos pendientes */}
                  {grupo.itemsPendientes.length > 0 && (
                    <div className="bg-amber-900/30 border border-amber-500/40 rounded-xl px-4 py-2 mb-3 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
                      <div className="text-xs">
                        <span className="text-amber-400 font-semibold">Medicamentos sin ticket asignado: </span>
                        <span className="text-amber-200">{grupo.itemsPendientes.join(', ')}</span>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 lg:grid-cols-[1fr_2fr] gap-4">
                    {/* Receta */}
                    <DocCard doc={grupo.receta} label="🏥 Receta" />

                    {/* Tickets */}
                    <div className="space-y-3">
                      {grupo.tickets.map((tm, ti) => (
                        <div key={ti} className="bg-slate-700/40 rounded-xl p-3 border border-sky-500/20">
                          <div className="flex items-center gap-2 mb-2 flex-wrap">
                            <span className="text-sky-400 text-xs font-bold">🧾 Ticket {ti + 1}</span>
                            <ScoreBadge score={tm.score} />
                            <span className="text-xs text-slate-400 flex items-center gap-1 ml-auto">
                              <Calendar className="w-3 h-3" />{tm.razonFecha}
                            </span>
                          </div>
                          <div className="flex gap-3">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={tm.ticket.preview} alt={tm.ticket.name} className="w-28 h-20 object-cover rounded-lg shrink-0" />
                            <div className="text-xs space-y-1 min-w-0">
                              {tm.ticket.analisis?.fechaTexto && <p>📅 <span className="text-slate-300">{tm.ticket.analisis.fechaTexto}</span></p>}
                              {(tm.ticket.analisis?.items.length ?? 0) > 0 && <p>💊 <span className="text-slate-300">{tm.ticket.analisis!.items.slice(0, 3).join(', ')}</span></p>}
                              {tm.ticket.analisis?.monto && <p>💰 <span className="text-slate-300">{tm.ticket.analisis.monto}</span></p>}
                              <p className="flex items-start gap-1 text-slate-400"><Package className="w-3 h-3 mt-0.5 shrink-0" />{tm.razonContenido}</p>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Sin par */}
            {/* Duplicados */}
            {duplicados.length > 0 && (
              <div className="mt-8">
                <h3 className="text-lg font-semibold text-purple-400 mb-3 flex items-center gap-2">
                  <span>🔁</span> Archivos duplicados ({duplicados.reduce((s, d) => s + d.archivos.length, 0)})
                  <span className="text-xs font-normal text-slate-400 ml-1">— guardados en carpeta &quot;Duplicados&quot; del ZIP</span>
                </h3>
                <div className="space-y-3">
                  {duplicados.map((dup, di) => (
                    <div key={di} className="bg-slate-800 rounded-xl p-3 border border-purple-500/30">
                      <p className="text-xs text-purple-400 font-semibold mb-2">
                        {dup.tipo === 'receta' ? '🏥 Receta' : '🧾 Ticket'} duplicado #{di + 1} — {dup.archivos.length} copias idénticas
                      </p>
                      <div className="flex gap-2 flex-wrap">
                        {dup.archivos.map((f, fi) => (
                          <div key={fi} className="text-center">
                            {f.preview
                              ? <img src={f.preview} alt={f.name} className="w-20 h-16 object-cover rounded-lg mb-1" /> // eslint-disable-line @next/next/no-img-element
                              : <div className="w-20 h-16 bg-slate-700 rounded-lg flex items-center justify-center mb-1"><span className="text-2xl">📄</span></div>
                            }
                            <p className="text-xs text-slate-400 truncate w-20">{f.name}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(sinParR.length > 0 || sinParT.length > 0) && (
              <div className="mt-8">
                <h3 className="text-lg font-semibold text-amber-400 mb-3 flex items-center gap-2">
                  <AlertCircle className="w-5 h-5" /> Sin par ({sinParR.length + sinParT.length})
                </h3>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  {[...sinParR, ...sinParT].map((img, i) => (
                    <div key={i} className="bg-slate-800 rounded-xl p-3 border border-amber-500/20">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img.preview} alt={img.name} className="w-full h-28 object-cover rounded-lg mb-2" />
                      <span className={`text-xs px-2 py-0.5 rounded-full ${img.tipo === 'receta' ? 'bg-emerald-700/50 text-emerald-300' : 'bg-sky-700/50 text-sky-300'}`}>
                        {img.tipo === 'receta' ? '🏥 Receta' : '🧾 Ticket'}
                      </span>
                      <p className="text-xs text-slate-400 truncate mt-1">{img.name}</p>
                      <p className="text-xs text-amber-500 mt-0.5">
                        {img.analisis?.fechaTexto ? `📅 ${img.analisis.fechaTexto}` : '⚠️ Sin fecha detectada'}
                      </p>
                      {img.analisis?.descripcion && <p className="text-xs text-slate-500 mt-1 italic">{img.analisis.descripcion}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
