// Question validation, shared by the seed script (scripts/seed-tingo.ts), the in-app
// JSON uploader (UploadTopicModal), and the in-app topic editor (TopicEditorModal).
// Isolated from src/Jeopardy (zero cross-imports, see README.md).

export type UploadQA = {
    question: string;
    code?: string;
    answer: string;
    wrong: string[];
};

// What the uploader accepts: a flat `questions` list (the easy one for teachers) or a
// Jeopardy-style `categories` object, so the same file can serve both games.
export type UploadTopicContent = {
    id?: string;
    name?: string;
    tagline?: string;
    questions?: UploadQA[];
    categories?: Record<string, UploadQA[][]>;
};

// One question ready to store, whatever the source format was
export type FlatQuestion = { category: string; level: number; qa: UploadQA };

export const MIN_UPLOAD_QUESTIONS = 5;
// One write batch holds 500 ops: the questions + the topic card must fit
export const MAX_UPLOAD_QUESTIONS = 400;
// Size caps mirrored 1:1 in firestore.rules (isTingoCustomTopic / isCustomQuestion)
export const MAX_TOPIC_NAME_CHARS = 60;
export const MAX_TAGLINE_CHARS = 120;
export const MAX_QUESTION_CHARS = 500;
export const MAX_OPTION_CHARS = 300;
export const MAX_CODE_CHARS = 1000;
export const MAX_CATEGORY_CHARS = 60;
export const DEFAULT_CATEGORY = "General";

// Seeded bank format (content/): 5 categories × 5 levels × ≥2 questions
const CATEGORIES_PER_TOPIC = 5;
const LEVELS_PER_CATEGORY = 5;
const MIN_PER_LEVEL = 2;

export type IssueSeverity = "error" | "warning";

export type ValidationField =
    | "json"
    | "name"
    | "tagline"
    | "questions"
    | "category"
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
    questionIndex?: number;
};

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

export function smartTrim(text: string, max: number): string {
    const clean = text.trim().replace(/\s+/g, " ");
    if (clean.length <= max) return clean;
    if (max <= 1) return clean.slice(0, max);
    const slice = clean.slice(0, max - 1);
    const lastSpace = slice.lastIndexOf(" ");
    const base = lastSpace >= Math.floor(max * 0.6) ? slice.slice(0, lastSpace) : slice;
    return `${base.replace(/[,.;:\-–—]+$/, "").trimEnd()}…`;
}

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
        tip = 'En JSON todas las claves y textos deben ir con comillas dobles ("texto"), nunca con comillas simples.';
    } else if (/bad control character|unterminated string/i.test(msg)) {
        tip = 'Hay un salto de línea o comilla doble sin escapar dentro de un texto. Usa \\n y \\".';
    }

    return {
        severity: "error",
        field: "json",
        location,
        message: `JSON inválido: ${msg}`,
        tip,
    };
}

export function analyzeTingoMeta(meta: { name?: string; tagline?: string }): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    const name = (meta.name ?? "").trim();
    const tagline = (meta.tagline ?? "").trim();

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
            tip: `Firestore limita el nombre a ${MAX_TOPIC_NAME_CHARS} caracteres. Acórtalo o usa el recorte rápido.`,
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

    return issues;
}

export function analyzeFlatQuestion(qa: UploadQA, where: string, questionIndex?: number, category?: string): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    if (category !== undefined && (!category.trim() || category.length > MAX_CATEGORY_CHARS)) {
        issues.push({
            severity: "error",
            field: "category",
            location: where,
            message: !category.trim()
                ? "La etiqueta de categoría está vacía."
                : `La categoría tiene ${category.length}/${MAX_CATEGORY_CHARS} caracteres.`,
            tip: `Usa una categoría corta de 1 a ${MAX_CATEGORY_CHARS} caracteres (ej. "${DEFAULT_CATEGORY}").`,
            questionIndex,
        });
    }

    if (!qa || typeof qa !== "object" || typeof qa.question !== "string" || typeof qa.answer !== "string" || !Array.isArray(qa.wrong)) {
        issues.push({
            severity: "error",
            field: "question",
            location: where,
            message: "No tiene la forma requerida { question, answer, wrong[3] }.",
            tip: 'Cada pregunta necesita "question" (texto), "answer" (texto) y "wrong" (arreglo de 3 textos).',
            questionIndex,
        });
        return issues;
    }

    if (qa.wrong.length !== 3 || qa.wrong.some((w) => typeof w !== "string")) {
        issues.push({
            severity: "error",
            field: "wrong",
            location: where,
            message: `Necesita exactamente 3 opciones incorrectas de texto (tiene ${qa.wrong.length}).`,
            tip: 'Asegúrate de que "wrong" tenga exactamente 3 strings distintos.',
            questionIndex,
        });
        return issues;
    }

    const options = [qa.answer, ...qa.wrong].map((o) => o.trim());
    if (!qa.question.trim()) {
        issues.push({
            severity: "error",
            field: "question",
            location: where,
            message: "El enunciado de la pregunta está vacío.",
            tip: "Escribe el texto de la pregunta.",
            questionIndex,
        });
    }
    if (options.some((o) => !o)) {
        issues.push({
            severity: "error",
            field: !qa.answer.trim() ? "answer" : "wrong",
            location: where,
            message: "Hay una opción vacía (respuesta correcta o incorrecta).",
            tip: "Completa la respuesta correcta y las 3 opciones incorrectas.",
            questionIndex,
        });
    }
    if (new Set(options.map((o) => o.toLowerCase())).size !== 4) {
        issues.push({
            severity: "error",
            field: "wrong",
            location: where,
            message: "Tiene opciones repetidas (sin distinguir mayúsculas).",
            tip: "Las 4 opciones (1 correcta + 3 incorrectas) deben ser todas distintas.",
            questionIndex,
        });
    }
    if (qa.question.length > MAX_QUESTION_CHARS) {
        const over = qa.question.length - MAX_QUESTION_CHARS;
        issues.push({
            severity: "error",
            field: "question",
            location: where,
            message: `La pregunta tiene ${qa.question.length}/${MAX_QUESTION_CHARS} caracteres (sobra${over === 1 ? "" : "n"} ${over}).`,
            tip: `Firestore limita cada pregunta a ${MAX_QUESTION_CHARS} caracteres.`,
            questionIndex,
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
            questionIndex,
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
                questionIndex,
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
            tip: `Mantén el bloque de código en hasta ${MAX_CODE_CHARS} caracteres.`,
            questionIndex,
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
            questionIndex,
        });
    }

    return issues;
}

const label = (qa: UploadQA | undefined) => {
    const s = String(qa?.question ?? "").trim();
    return s ? `"${s.slice(0, 45)}${s.length > 45 ? "…" : ""}"` : "(sin texto)";
};

// Validates a flat list directly (used by TopicEditorModal)
export function analyzeTingoQuestions(questions: FlatQuestion[], meta?: { name?: string; tagline?: string }): ValidationIssue[] {
    const issues: ValidationIssue[] = meta ? analyzeTingoMeta(meta) : [];
    if (questions.length < MIN_UPLOAD_QUESTIONS) {
        issues.push({
            severity: "error",
            field: "total",
            location: "Total de preguntas",
            message: `Se necesitan al menos ${MIN_UPLOAD_QUESTIONS} preguntas y hay ${questions.length}.`,
            tip: `Agrega ${MIN_UPLOAD_QUESTIONS - questions.length} pregunta${MIN_UPLOAD_QUESTIONS - questions.length === 1 ? "" : "s"} más.`,
        });
    }
    if (questions.length > MAX_UPLOAD_QUESTIONS) {
        issues.push({
            severity: "error",
            field: "total",
            location: "Total de preguntas",
            message: `Máximo ${MAX_UPLOAD_QUESTIONS} preguntas por tema y hay ${questions.length}.`,
            tip: `Reduce el total a ${MAX_UPLOAD_QUESTIONS} o menos para caber en un lote de Firestore.`,
        });
    }
    questions.forEach(({ category, qa }, i) => {
        issues.push(...analyzeFlatQuestion(qa, `#${i + 1} ${label(qa)}`, i, category));
    });
    return issues;
}

// Structured upload analyzer accepting either flat `questions` or Jeopardy `categories`
export function analyzeTingoUpload(content: UploadTopicContent): { questions: FlatQuestion[]; issues: ValidationIssue[] } {
    const questions: FlatQuestion[] = [];
    const issues: ValidationIssue[] = [];

    if (Array.isArray(content.questions)) {
        for (const qa of content.questions) questions.push({ category: DEFAULT_CATEGORY, level: 1, qa });
    } else if (content.categories && typeof content.categories === "object" && !Array.isArray(content.categories)) {
        for (const [category, levels] of Object.entries(content.categories)) {
            if (!category.trim() || category.length > MAX_CATEGORY_CHARS) {
                issues.push({
                    severity: "error",
                    field: "category",
                    location: `Categoría "${category.slice(0, 30)}"`,
                    message: !category.trim()
                        ? "Nombre de categoría vacío."
                        : `Tiene ${category.length}/${MAX_CATEGORY_CHARS} caracteres (sobran ${category.length - MAX_CATEGORY_CHARS}).`,
                    tip: `Firestore exige categorías de 1 a ${MAX_CATEGORY_CHARS} caracteres.`,
                });
            }
            if (!Array.isArray(levels) || levels.some((l) => !Array.isArray(l))) {
                issues.push({
                    severity: "error",
                    field: "questions",
                    location: `Categoría "${category}"`,
                    message: "Debe ser una lista de niveles, cada uno una lista de preguntas.",
                    tip: 'En Tingo también puedes usar el formato simple: { "questions": [ { question, answer, wrong[3] } ] }.',
                });
                continue;
            }
            levels.forEach((qas, level) => qas.forEach((qa) => questions.push({ category, level: Math.min(level + 1, 5), qa })));
        }
    } else {
        return {
            questions: [],
            issues: [
                {
                    severity: "error",
                    field: "questions",
                    location: "Estructura JSON",
                    message: 'Falta la lista "questions" (o el objeto "categories").',
                    tip: 'Descarga la plantilla para ver el formato: { "name": "...", "questions": [ { "question", "answer", "wrong": [3] } ] }.',
                },
            ],
        };
    }

    issues.push(...analyzeTingoQuestions(questions));
    return { questions, issues };
}

// Backward-compatible flat error list for scripts/seed-tingo.ts
export function validateTopic(topic: { categories: Record<string, UploadQA[][]> }, name = "topic"): string[] {
    const errors: string[] = [];
    const entries = Object.entries(topic.categories ?? {});
    if (entries.length !== CATEGORIES_PER_TOPIC) errors.push(`${name}: se esperan ${CATEGORIES_PER_TOPIC} categorías, hay ${entries.length}`);
    for (const [category, levels] of entries) {
        if (levels.length !== LEVELS_PER_CATEGORY) errors.push(`${name} / ${category}: se esperan ${LEVELS_PER_CATEGORY} niveles, hay ${levels.length}`);
        levels.forEach((qas, level) => {
            if (qas.length < MIN_PER_LEVEL) errors.push(`${name} / ${category} nivel ${level + 1}: necesita al menos ${MIN_PER_LEVEL} preguntas`);
            for (const qa of qas) {
                for (const iss of analyzeFlatQuestion(qa, `${name} / ${category}: ${label(qa)}`)) {
                    if (iss.severity === "error") errors.push(`${iss.location}: ${iss.message}`);
                }
            }
        });
    }
    return errors;
}

// Backward-compatible uploader parser used by scripts/tingo-test.ts
export function parseUpload(content: UploadTopicContent): { questions: FlatQuestion[]; errors: string[] } {
    const { questions, issues } = analyzeTingoUpload(content);
    const errors = issues.filter((i) => i.severity === "error").map((i) => `${i.location}: ${i.message}`);
    return { questions, errors };
}

export const slug = (text: string) =>
    text
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "") // accents off: "Programación" → "programacion"
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");
