// Topic content validation, shared by the seed script (scripts/seed-questions.ts),
// the in-app JSON uploader (UploadTopicModal), and the in-app topic editor.
// One source of truth for playable topic rules — 1:1 parity with firestore.rules.

export type UploadQA = {
    question: string;
    code?: string;
    answer: string;
    wrong: string[];
};

// What the uploader accepts as JSON (id/name/tagline/group travel with the file;
// the modal lets the teacher override them before uploading)
export type UploadTopicContent = {
    id?: string;
    name?: string;
    tagline?: string;
    group?: string;
    categories: Record<string, UploadQA[][]>;
};

export const CATEGORIES_PER_TOPIC = 5;
export const LEVELS_PER_CATEGORY = 5;
export const MIN_PER_LEVEL = 2;

// Size caps mirrored 1:1 in firestore.rules (isCustomTopic / isCustomQuestion)
export const MAX_TOPIC_NAME_CHARS = 60;
export const MAX_TAGLINE_CHARS = 120;
export const MAX_GROUP_ID_CHARS = 30;
export const MAX_CATEGORY_CHARS = 60;
export const MAX_QUESTION_CHARS = 500;
export const MAX_OPTION_CHARS = 300;
export const MAX_CODE_CHARS = 1000;
// Safely under Firestore's 500-op writeBatch limit (leaves room for the topic card)
export const MAX_TOTAL_QUESTIONS = 400;

export type IssueSeverity = "error" | "warning";

export type ValidationField =
    | "json"
    | "name"
    | "tagline"
    | "group"
    | "categories"
    | "category"
    | "level"
    | "question"
    | "answer"
    | "wrong"
    | "code"
    | "balance"
    | "total";

export type ValidationIssue = {
    severity: IssueSeverity;
    field: ValidationField;
    location: string;
    message: string;
    tip?: string;
    categoryName?: string;
    levelIndex?: number;
    questionIndex?: number;
};

export type TopicMetaInput = {
    name?: string;
    tagline?: string;
    group?: string;
    rawGroup?: string;
};

export type GroupChoice = { id: string; name: string };

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

// Players spot it when the correct answer is always the longest (or shortest) option.
// Flag it only when it's a clear giveaway: more words than every wrong option AND
// 1.5x the characters of the longest one (or the symmetric case).
export function lengthGiveaway(answer: string, wrong: string[]): "longest" | "shortest" | null {
    const aw = words(answer);
    const ac = answer.length;
    const ww = wrong.map(words);
    const wc = wrong.map((w) => w.length);
    if (ww.every((n) => aw > n) && ac > 1.5 * Math.max(...wc)) return "longest";
    if (ww.every((n) => aw < n) && 1.5 * ac < Math.min(...wc)) return "shortest";
    return null;
}

export function lengthGiveawayDetail(answer: string, wrong: string[]): { kind: "longest" | "shortest"; detail: string; tip: string } | null {
    const kind = lengthGiveaway(answer, wrong);
    if (!kind) return null;
    const aw = words(answer);
    const ac = answer.length;
    const ww = wrong.map(words);
    const wc = wrong.map((w) => w.length);
    if (kind === "longest") {
        return {
            kind,
            detail: `Correcta: ${aw} pal. (${ac} car.) vs. incorrectas: máx. ${Math.max(...ww)} pal. (${Math.max(...wc)} car.)`,
            tip: "Acorta la respuesta correcta o amplía un poco las opciones incorrectas para que no delate cuál es la buena.",
        };
    }
    return {
        kind,
        detail: `Correcta: ${aw} pal. (${ac} car.) vs. incorrectas: mín. ${Math.min(...ww)} pal. (${Math.min(...wc)} car.)`,
        tip: "Amplía un poco la respuesta correcta o haz más concisas las opciones incorrectas para equilibrarlas.",
    };
}

// Safe word-boundary trim used by 1-click quick-fix buttons
export function smartTrim(text: string, max: number): string {
    const clean = text.trim().replace(/\s+/g, " ");
    if (clean.length <= max) return clean;
    if (max <= 1) return clean.slice(0, max);
    const slice = clean.slice(0, max - 1);
    const lastSpace = slice.lastIndexOf(" ");
    const base = lastSpace >= Math.floor(max * 0.6) ? slice.slice(0, lastSpace) : slice;
    return `${base.replace(/[,.;:\-–—]+$/, "").trimEnd()}…`;
}

// Detects JSON pasted with ```json ... ``` markdown fences from an AI chat
export function stripJsonFences(raw: string): string | null {
    const trimmed = raw.trim();
    const match = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
    return match ? match[1].trim() : null;
}

function positionToLineCol(text: string, pos: number): { line: number; col: number } {
    const clamped = Math.max(0, Math.min(pos, text.length));
    const before = text.slice(0, clamped);
    const lines = before.split("\n");
    return { line: lines.length, col: lines[lines.length - 1].length + 1 };
}

// Turns a raw JSON.parse error into a human-friendly Spanish diagnostic with line/column & fix tip
export function diagnoseJsonError(raw: string, err: unknown): ValidationIssue {
    const msg = err instanceof Error ? err.message : String(err);

    if (stripJsonFences(raw) !== null) {
        return {
            severity: "error",
            field: "json",
            location: "Formato JSON",
            message: "El texto incluye marcas de bloque de código (```json ... ```).",
            tip: 'Quita las líneas con ``` al inicio y al final (o usa el botón "Quitar marcas ```json").',
        };
    }

    // Extract line/col from Chromium/V8 ("at position 123" or "line 4 column 5") or Firefox/Safari
    let line: number | null = null;
    let col: number | null = null;
    const lcMatch = msg.match(/line\s+(\d+)\s+column\s+(\d+)/i);
    if (lcMatch) {
        line = Number(lcMatch[1]);
        col = Number(lcMatch[2]);
    } else {
        const posMatch = msg.match(/position\s+(\d+)/i);
        if (posMatch) {
            const lc = positionToLineCol(raw, Number(posMatch[1]));
            line = lc.line;
            col = lc.col;
        }
    }

    const location = line !== null && col !== null ? `JSON (línea ${line}, col ${col})` : "Formato JSON";
    let tip = "Verifica comas entre elementos, comillas dobles en claves/textos y llaves/corchetes cerrados.";

    if (/,\s*[}\]]/.test(raw)) {
        tip = 'Parece haber una coma sobrante antes de una llave "}" o corchete "]" (trailing comma). Elimínala.';
    } else if (/unexpected end of json|unterminated|eof/i.test(msg)) {
        tip = 'El JSON parece incompleto o cortado: falta cerrar alguna llave "}", corchete "]" o comilla doble.';
    } else if (/expected property name|single quote|unexpected token '/i.test(msg) || /'[^']*'\s*:/.test(raw)) {
        tip = 'En JSON todas las claves y textos deben ir con comillas dobles ("texto"), nunca con comillas simples (\'texto\').';
    } else if (/bad control character|unterminated string/i.test(msg)) {
        tip = 'Hay un salto de línea o comilla doble sin escapar dentro de un texto. Usa \\n para saltos de línea y \\" para comillas internas.';
    } else if (/expected ',' or '}'|expected ',' or ']'/i.test(msg)) {
        tip = "Falta una coma entre dos propiedades o elementos, o hay comillas dobles sin escapar dentro de una pregunta/opción.";
    }

    return {
        severity: "error",
        field: "json",
        location,
        message: `JSON inválido: ${msg}`,
        tip,
    };
}

// Validates topic metadata against firestore.rules (`isCustomTopic`) and available groups
export function analyzeTopicMeta(meta: TopicMetaInput, availableGroups?: GroupChoice[]): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    const name = (meta.name ?? "").trim();
    const tagline = (meta.tagline ?? "").trim();
    const group = (meta.group ?? "").trim();

    if (!name) {
        issues.push({
            severity: "error",
            field: "name",
            location: "Nombre del tema",
            message: "El nombre del tema es obligatorio.",
            tip: `Escribe un título claro de hasta ${MAX_TOPIC_NAME_CHARS} caracteres.`,
        });
    } else if (name.length > MAX_TOPIC_NAME_CHARS) {
        const over = name.length - MAX_TOPIC_NAME_CHARS;
        issues.push({
            severity: "error",
            field: "name",
            location: "Nombre del tema",
            message: `Tiene ${name.length}/${MAX_TOPIC_NAME_CHARS} caracteres (sobra${over === 1 ? "" : "n"} ${over}).`,
            tip: `Firestore limita el nombre a ${MAX_TOPIC_NAME_CHARS} caracteres. Acórtalo manualmente o usa el recorte rápido.`,
        });
    }

    if (tagline.length > MAX_TAGLINE_CHARS) {
        const over = tagline.length - MAX_TAGLINE_CHARS;
        issues.push({
            severity: "error",
            field: "tagline",
            location: "Descripción corta",
            message: `Tiene ${tagline.length}/${MAX_TAGLINE_CHARS} caracteres (sobra${over === 1 ? "" : "n"} ${over}).`,
            tip: `Firestore rechaza descripciones de más de ${MAX_TAGLINE_CHARS} caracteres. Acórtala o usa el recorte rápido.`,
        });
    }

    if (!group) {
        issues.push({
            severity: "error",
            field: "group",
            location: "Categoría (grupo)",
            message: "Debes elegir una categoría donde aparecerá el tema.",
            tip: "Selecciona una categoría en la lista.",
        });
    } else if (group.length > MAX_GROUP_ID_CHARS) {
        const over = group.length - MAX_GROUP_ID_CHARS;
        issues.push({
            severity: "error",
            field: "group",
            location: "Categoría (grupo)",
            message: `El ID de categoría "${group}" tiene ${group.length}/${MAX_GROUP_ID_CHARS} caracteres (sobra${over === 1 ? "" : "n"} ${over}).`,
            tip: `El identificador interno de categoría no puede superar ${MAX_GROUP_ID_CHARS} caracteres.`,
        });
    }

    const rawGroup = meta.rawGroup?.trim();
    if (rawGroup && availableGroups && !availableGroups.some((g) => g.id === rawGroup)) {
        issues.push({
            severity: "warning",
            field: "group",
            location: "Categoría del JSON",
            message: `El JSON indica "group": "${rawGroup}", que no existe en las categorías actuales.`,
            tip: `Se seleccionó una categoría disponible por defecto. Puedes elegir otra abajo antes de subir.`,
        });
    }

    return issues;
}

// Validates the 5×5 board structure and every question, returning structured diagnostics
export function analyzeTopicContent(topic: { categories?: Record<string, UploadQA[][]> } | null | undefined, label = "tema"): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    const categories = topic?.categories;
    if (!categories || typeof categories !== "object" || Array.isArray(categories)) {
        return [
            {
                severity: "error",
                field: "categories",
                location: label,
                message: 'Falta el objeto "categories" con las 5 categorías del tablero.',
                tip: 'Descarga la plantilla para ver la estructura exacta: { "categories": { "Cat 1": [ [..], [..], [..], [..], [..] ], ... } }.',
            },
        ];
    }

    const names = Object.keys(categories);
    if (names.length !== CATEGORIES_PER_TOPIC) {
        issues.push({
            severity: "error",
            field: "categories",
            location: label,
            message: `Se esperan exactamente ${CATEGORIES_PER_TOPIC} categorías y hay ${names.length}.`,
            tip: names.length < CATEGORIES_PER_TOPIC
                ? `Agrega ${CATEGORIES_PER_TOPIC - names.length} categoría${CATEGORIES_PER_TOPIC - names.length === 1 ? "" : "s"} más para completar el tablero 5×5.`
                : `Combina o elimina ${names.length - CATEGORIES_PER_TOPIC} categoría${names.length - CATEGORIES_PER_TOPIC === 1 ? "" : "s"} para dejar exactamente ${CATEGORIES_PER_TOPIC}.`,
        });
    }

    const seenSlugs = new Map<string, string>();
    let totalQuestions = 0;

    for (const [catName, levels] of Object.entries(categories)) {
        const trimmedCat = catName.trim();
        if (!trimmedCat) {
            issues.push({
                severity: "error",
                field: "category",
                location: `${label} / (vacía)`,
                message: "Hay una categoría con nombre vacío.",
                tip: `Asigna un nombre descriptivo de 1 a ${MAX_CATEGORY_CHARS} caracteres.`,
                categoryName: catName,
            });
        } else if (catName.length > MAX_CATEGORY_CHARS) {
            const over = catName.length - MAX_CATEGORY_CHARS;
            issues.push({
                severity: "error",
                field: "category",
                location: `${label} / ${catName.slice(0, 32)}…`,
                message: `El nombre de categoría tiene ${catName.length}/${MAX_CATEGORY_CHARS} caracteres (sobra${over === 1 ? "" : "n"} ${over}).`,
                tip: `Firestore exige que cada categoría tenga máximo ${MAX_CATEGORY_CHARS} caracteres. Acorta el título.`,
                categoryName: catName,
            });
        }

        const catSlug = slug(catName);
        if (trimmedCat && !catSlug) {
            issues.push({
                severity: "error",
                field: "category",
                location: `${label} / ${catName}`,
                message: "El nombre de categoría no tiene letras ni números para generar un ID.",
                tip: "Usa al menos una letra o número en el nombre de la categoría (no solo emojis o símbolos).",
                categoryName: catName,
            });
        } else if (catSlug) {
            const prev = seenSlugs.get(catSlug);
            if (prev) {
                issues.push({
                    severity: "error",
                    field: "category",
                    location: `${label} / ${catName}`,
                    message: `Choca con la categoría "${prev}" (generan el mismo ID "${catSlug}").`,
                    tip: "Diferencia los nombres de ambas categorías para evitar que sus preguntas se sobrescriban.",
                    categoryName: catName,
                });
            } else {
                seenSlugs.set(catSlug, catName);
            }
        }

        if (!Array.isArray(levels)) {
            issues.push({
                severity: "error",
                field: "level",
                location: `${label} / ${catName}`,
                message: `Debe ser una lista de ${LEVELS_PER_CATEGORY} niveles de dificultad.`,
                tip: "Cada categoría debe mapear a un arreglo de 5 arreglos (niveles 200, 400, 600, 800 y 1000).",
                categoryName: catName,
            });
            continue;
        }
        if (levels.length !== LEVELS_PER_CATEGORY) {
            issues.push({
                severity: "error",
                field: "level",
                location: `${label} / ${catName}`,
                message: `Se esperan ${LEVELS_PER_CATEGORY} niveles y hay ${levels.length}.`,
                tip: "Asegúrate de tener exactamente 5 arreglos por categoría (niveles 1 a 5).",
                categoryName: catName,
            });
        }

        levels.forEach((qas, level) => {
            const points = (level + 1) * 200;
            if (!Array.isArray(qas)) {
                issues.push({
                    severity: "error",
                    field: "level",
                    location: `${catName} · nivel ${level + 1} (${points})`,
                    message: "Debe ser una lista de preguntas.",
                    tip: `Envuelve las preguntas del nivel ${level + 1} dentro de un arreglo [ ... ].`,
                    categoryName: catName,
                    levelIndex: level,
                });
                return;
            }
            if (qas.length < MIN_PER_LEVEL) {
                issues.push({
                    severity: "error",
                    field: "level",
                    location: `${catName} · nivel ${level + 1} (${points})`,
                    message: `Tiene ${qas.length} pregunta${qas.length === 1 ? "" : "s"} y necesita al menos ${MIN_PER_LEVEL}.`,
                    tip: `Agrega ${MIN_PER_LEVEL - qas.length} pregunta${MIN_PER_LEVEL - qas.length === 1 ? "" : "s"} más a este nivel para evitar repeticiones entre partidas.`,
                    categoryName: catName,
                    levelIndex: level,
                });
            }

            qas.forEach((qa, qIndex) => {
                totalQuestions++;
                const preview = String(qa?.question ?? "").trim().slice(0, 45);
                const where = `${catName} · nivel ${level + 1} #${qIndex + 1}${preview ? ` ("${preview}${String(qa?.question ?? "").trim().length > 45 ? "…" : ""}")` : ""}`;

                if (!qa || typeof qa !== "object" || typeof qa.question !== "string" || typeof qa.answer !== "string" || !Array.isArray(qa.wrong)) {
                    issues.push({
                        severity: "error",
                        field: "question",
                        location: where,
                        message: "No tiene la forma requerida { question, answer, wrong[3] }.",
                        tip: 'Cada pregunta necesita "question" (texto), "answer" (texto) y "wrong" (arreglo de 3 textos).',
                        categoryName: catName,
                        levelIndex: level,
                        questionIndex: qIndex,
                    });
                    return;
                }

                if (qa.wrong.length !== 3 || qa.wrong.some((w) => typeof w !== "string")) {
                    issues.push({
                        severity: "error",
                        field: "wrong",
                        location: where,
                        message: `Necesita exactamente 3 opciones incorrectas de texto (tiene ${qa.wrong.length}).`,
                        tip: 'Asegúrate de que "wrong" tenga exactamente 3 strings distintos.',
                        categoryName: catName,
                        levelIndex: level,
                        questionIndex: qIndex,
                    });
                    return;
                }

                const options = [qa.answer, ...qa.wrong].map((o) => o.trim());
                if (!qa.question.trim()) {
                    issues.push({
                        severity: "error",
                        field: "question",
                        location: where,
                        message: "El enunciado de la pregunta está vacío.",
                        tip: "Escribe el texto de la pregunta.",
                        categoryName: catName,
                        levelIndex: level,
                        questionIndex: qIndex,
                    });
                }
                if (options.some((o) => !o)) {
                    issues.push({
                        severity: "error",
                        field: !qa.answer.trim() ? "answer" : "wrong",
                        location: where,
                        message: "Hay una opción vacía (respuesta correcta o incorrecta).",
                        tip: "Completa la respuesta correcta y las 3 opciones incorrectas.",
                        categoryName: catName,
                        levelIndex: level,
                        questionIndex: qIndex,
                    });
                }
                if (new Set(options.map((o) => o.toLowerCase())).size !== 4) {
                    issues.push({
                        severity: "error",
                        field: "wrong",
                        location: where,
                        message: "Tiene opciones repetidas (sin distinguir mayúsculas).",
                        tip: "Las 4 opciones (1 correcta + 3 incorrectas) deben ser todas diferentes.",
                        categoryName: catName,
                        levelIndex: level,
                        questionIndex: qIndex,
                    });
                }
                if (qa.question.length > MAX_QUESTION_CHARS) {
                    const over = qa.question.length - MAX_QUESTION_CHARS;
                    issues.push({
                        severity: "error",
                        field: "question",
                        location: where,
                        message: `La pregunta tiene ${qa.question.length}/${MAX_QUESTION_CHARS} caracteres (sobra${over === 1 ? "" : "n"} ${over}).`,
                        tip: `Firestore limita cada pregunta a ${MAX_QUESTION_CHARS} caracteres. Haz el enunciado más directo.`,
                        categoryName: catName,
                        levelIndex: level,
                        questionIndex: qIndex,
                    });
                }
                if (qa.answer.length > MAX_OPTION_CHARS) {
                    const over = qa.answer.length - MAX_OPTION_CHARS;
                    issues.push({
                        severity: "error",
                        field: "answer",
                        location: where,
                        message: `La respuesta correcta tiene ${qa.answer.length}/${MAX_OPTION_CHARS} caracteres (sobra${over === 1 ? "" : "n"} ${over}).`,
                        tip: `Reduce la respuesta correcta a máximo ${MAX_OPTION_CHARS} caracteres.`,
                        categoryName: catName,
                        levelIndex: level,
                        questionIndex: qIndex,
                    });
                }
                qa.wrong.forEach((w, wi) => {
                    if (w.length > MAX_OPTION_CHARS) {
                        const over = w.length - MAX_OPTION_CHARS;
                        issues.push({
                            severity: "error",
                            field: "wrong",
                            location: where,
                            message: `La opción incorrecta #${wi + 1} tiene ${w.length}/${MAX_OPTION_CHARS} caracteres (sobra${over === 1 ? "" : "n"} ${over}).`,
                            tip: `Reduce esa opción a máximo ${MAX_OPTION_CHARS} caracteres.`,
                            categoryName: catName,
                            levelIndex: level,
                            questionIndex: qIndex,
                        });
                    }
                });
                if (qa.code !== undefined && (typeof qa.code !== "string" || qa.code.length > MAX_CODE_CHARS)) {
                    const len = typeof qa.code === "string" ? qa.code.length : 0;
                    issues.push({
                        severity: "error",
                        field: "code",
                        location: where,
                        message:
                            typeof qa.code !== "string"
                                ? 'El campo "code" debe ser texto.'
                                : `El bloque de código tiene ${len}/${MAX_CODE_CHARS} caracteres (sobran ${len - MAX_CODE_CHARS}).`,
                        tip: `Mantén el fragmento de código conciso (hasta ${MAX_CODE_CHARS} caracteres).`,
                        categoryName: catName,
                        levelIndex: level,
                        questionIndex: qIndex,
                    });
                }
                const giveaway = lengthGiveawayDetail(qa.answer, qa.wrong);
                if (giveaway) {
                    issues.push({
                        severity: "error",
                        field: "balance",
                        location: where,
                        message: `La respuesta correcta es claramente la ${giveaway.kind === "longest" ? "más larga" : "más corta"} (${giveaway.detail}).`,
                        tip: giveaway.tip,
                        categoryName: catName,
                        levelIndex: level,
                        questionIndex: qIndex,
                    });
                }
            });
        });
    }

    if (totalQuestions > MAX_TOTAL_QUESTIONS) {
        issues.push({
            severity: "error",
            field: "total",
            location: label,
            message: `El tema tiene ${totalQuestions} preguntas y el máximo permitido por subida es ${MAX_TOTAL_QUESTIONS}.`,
            tip: `Firestore permite hasta 500 operaciones por lote; reduce el total a ${MAX_TOTAL_QUESTIONS} o menos (ej. 2–4 preguntas por nivel).`,
        });
    }

    return issues;
}

// Combined validator for the in-app uploader and topic editor (content + metadata)
export function analyzeTopicUpload(
    content: Partial<UploadTopicContent> | null | undefined,
    meta?: TopicMetaInput,
    availableGroups?: GroupChoice[]
): ValidationIssue[] {
    const label = meta?.name?.trim() || content?.name?.trim() || content?.id?.trim() || "tema";
    const contentIssues = analyzeTopicContent(content, label);
    const metaIssues = meta ? analyzeTopicMeta(meta, availableGroups) : [];
    return [...metaIssues, ...contentIssues];
}

// Backward-compatible flat error list used by scripts/seed-questions.ts (empty array = valid).
export function validateTopic(topic: { categories: Record<string, UploadQA[][]> }, label = "topic"): string[] {
    return analyzeTopicContent(topic, label)
        .filter((i) => i.severity === "error")
        .map((i) => `${i.location}: ${i.message}`);
}

export const slug = (text: string) =>
    text
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");
