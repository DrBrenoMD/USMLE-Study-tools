// =========================================================================
// Parser Universal de Questões em Markdown (.md) + Preparador de Fala + Tradução PT-BR
// Compatível com os arquivos exportados pela extensão Qbankly USMLE Automator
// e com blocos de questões USMLE / UWorld / AMBOSS formatados em Markdown.
// =========================================================================

export interface ParsedChoice {
  letter: string;
  text: string;
  percentage?: string;
  isCorrect: boolean;
  wasPreviouslySelected?: boolean;
}

export interface ParsedMarkdownQuestion {
  id: string;
  index: number;
  qid: string;
  subject: string;
  system: string;
  stem: string;
  choices: ParsedChoice[];
  correctChoice: string;
  explanation: string;
  educationalObjective: string;
  notes: string[];
  rawBlock?: string;
}

export interface TranslatedMarkdownQuestion {
  stem: string;
  choices: Record<string, string>;
  explanation: string;
  educationalObjective: string;
}

export interface SavedMarkdownPack {
  id: string;
  name: string;
  createdAt: number;
  questions: ParsedMarkdownQuestion[];
}

/**
 * Converte texto Markdown (incluindo tabelas, negrito, links e listas) em texto fluido
 * para leitura natural por síntese de voz (evita ler símbolos como **, ### ou |---|---|).
 */
export function cleanMarkdownForSpeech(raw: string): string {
  if (!raw) return '';
  let text = raw;

  // Remove blocos de imagem markdown ![alt](url) -> mantém alt se descritivo
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt) => (alt ? ` ${alt} ` : ' '));
  // Remove links markdown [label](url) -> mantém label
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  // Remove URLs cruas
  text = text.replace(/https?:\/\/\S+/gi, '');
  // Remove tags HTML residuais
  text = text.replace(/<[^>]+>/g, ' ');

  // Converte tabelas Markdown em frases legíveis linha por linha
  const lines = text.split('\n');
  const processedLines: string[] = [];
  let tableHeaders: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^\|.*\|$/.test(trimmed)) {
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.replace(/\*\*/g, '').replace(/\*/g, '').trim());

      // Linha separadora |---|---|
      if (cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) {
        continue;
      }

      if (tableHeaders.length === 0) {
        tableHeaders = cells;
        if (cells.filter(Boolean).length === 1) {
          processedLines.push(`${cells.filter(Boolean)[0]}.`);
        }
      } else {
        if (cells.length === 2 && cells[0] && cells[1]) {
          processedLines.push(`${cells[0]}: ${cells[1]}.`);
        } else if (tableHeaders.length === cells.length && tableHeaders.some(Boolean)) {
          const pairs = cells
            .map((val, idx) => (val ? `${tableHeaders[idx] ? `${tableHeaders[idx]} ` : ''}${val}` : ''))
            .filter(Boolean);
          if (pairs.length > 0) processedLines.push(`${pairs.join(', ')}.`);
        } else {
          const joined = cells.filter(Boolean).join(', ');
          if (joined) processedLines.push(`${joined}.`);
        }
      }
    } else {
      tableHeaders = [];
      processedLines.push(lines[i]);
    }
  }

  text = processedLines.join('\n');

  // Remove marcadores de formatação Markdown
  text = text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*_]{3,}\s*$/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*>\s*/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, ' and ')
    .replace(/&lt;/gi, ' less than ')
    .replace(/&gt;/gi, ' greater than ')
    .replace(/\|/g, ', ')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return text;
}

/**
 * Quebra um texto longo em frases curtas (~140-200 chars) para síntese de voz estável
 * (impede travamento do speechSynthesis em dispositivos móveis Android/iOS).
 */
export function splitIntoSpeechSentences(text: string, maxLen = 210): string[] {
  const clean = cleanMarkdownForSpeech(text);
  if (!clean) return [];

  const rawSentences = clean.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) || [clean];
  const output: string[] = [];

  for (const s of rawSentences) {
    const trimmed = s.trim();
    if (!trimmed || trimmed.length < 2) continue;

    if (trimmed.length <= maxLen) {
      output.push(trimmed);
    } else {
      // Quebra frases muito longas por vírgula / ponto e vírgula / espaço
      let rest = trimmed;
      while (rest.length > maxLen) {
        let splitAt = rest.lastIndexOf('; ', maxLen);
        if (splitAt < 60) splitAt = rest.lastIndexOf(', ', maxLen);
        if (splitAt < 60) splitAt = rest.lastIndexOf(' ', maxLen);
        if (splitAt < 40) splitAt = maxLen;
        output.push(rest.slice(0, splitAt + 1).trim());
        rest = rest.slice(splitAt + 1).trim();
      }
      if (rest) output.push(rest);
    }
  }

  return output;
}

function stripInlineDisplayMd(str: string): string {
  return (str || '')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Faz o parse completo de um arquivo Markdown de questões (formato Qbankly Automator ou genérico).
 */
export function parseMarkdownQuestions(markdownContent: string): ParsedMarkdownQuestion[] {
  if (!markdownContent || !markdownContent.trim()) return [];

  const normalized = markdownContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Divide pelos cabeçalhos de questão (## Questão 1..., ## Question 1..., # Questão 1...)
  const headingRegex = /^(?:#{1,3}\s*(?:Quest[aã]o|Question)\s*\d+[^\n]*)$/gim;
  const matches = [...normalized.matchAll(headingRegex)];

  let rawBlocks: string[] = [];
  if (matches.length > 0) {
    for (let i = 0; i < matches.length; i++) {
      const start = matches[i].index ?? 0;
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? normalized.length) : normalized.length;
      rawBlocks.push(normalized.slice(start, end).trim());
    }
  } else {
    // Fallback: divide por separadores --- se houver múltiplos blocos com alternativas A) B) C)
    const hrBlocks = normalized
      .split(/\n-{3,}\n/)
      .map((b) => b.trim())
      .filter((b) => /(?:^|\n)\s*(?:[-*]\s*)?\*{0,2}[A-E][\.\)]\*{0,2}\s+/m.test(b));
    rawBlocks = hrBlocks.length > 0 ? hrBlocks : [normalized.trim()];
  }

  const parsed: ParsedMarkdownQuestion[] = [];

  rawBlocks.forEach((block, idx) => {
    if (!block) return;

    const firstLine = block.split('\n')[0] || '';
    const qNumMatch = firstLine.match(/(?:Quest[aã]o|Question)\s*(\d+)/i);
    const qidMatch =
      firstLine.match(/QID\s*[:#]?\s*([A-Za-z0-9_-]+)/i) ||
      block.match(/\bQID\s*[:#]?\s*([A-Za-z0-9_-]+)/i);

    const qNum = qNumMatch ? parseInt(qNumMatch[1], 10) : idx + 1;
    const qid = qidMatch ? qidMatch[1].trim() : `Q-${qNum}`;

    const subjectMatch = block.match(/-\s*\*\*Disciplina[^:]*:\*\*\s*([^\n]+)/i) ||
      block.match(/(?:Disciplina|Subject)\s*:\s*([^\n|]+)/i);
    const systemMatch = block.match(/-\s*\*\*Sistema[^:]*:\*\*\s*([^\n]+)/i) ||
      block.match(/(?:Sistema|System)\s*:\s*([^\n|]+)/i);
    const gabaritoHeaderMatch = block.match(/\*\*Gabarito:\*\*\s*([A-H])\b/i) ||
      block.match(/(?:Gabarito|Correct\s*Answer)\s*:\s*\*{0,2}([A-H])\*{0,2}\b/i);

    const subject = subjectMatch ? stripInlineDisplayMd(subjectMatch[1]) : 'General';
    const system = systemMatch ? stripInlineDisplayMd(systemMatch[1]) : 'General';

    // Extrai seções marcadas por ### ...
    const sectionRegex = /^###\s+([^\n]+)$/gm;
    const secMatches = [...block.matchAll(sectionRegex)];
    const sections: Record<string, string> = {};

    if (secMatches.length > 0) {
      for (let s = 0; s < secMatches.length; s++) {
        const title = secMatches[s][1].trim().toLowerCase();
        const start = (secMatches[s].index ?? 0) + secMatches[s][0].length;
        const end = s + 1 < secMatches.length ? (secMatches[s + 1].index ?? block.length) : block.length;
        const body = block
          .slice(start, end)
          .replace(/\n-{3,}\s*$/, '')
          .trim();

        if (title.includes('enunciado') || title.includes('stem') || title.includes('vignette') || title.includes('pergunta')) {
          sections.stem = body;
        } else if (title.includes('alternativa') || title.includes('option') || title.includes('choice')) {
          sections.choices = body;
        } else if (title.includes('objetivo') || title.includes('objective') || title.includes('bottom line')) {
          sections.objective = body;
        } else if (title.includes('explica') || title.includes('explanation') || title.includes('coment')) {
          sections.explanation = body;
        } else if (title.includes('anota') || title.includes('note')) {
          sections.notes = body;
        }
      }
    }

    // Parse de alternativas
    const choices: ParsedChoice[] = [];
    const choiceSource = sections.choices || block;
    const choiceLines = choiceSource.split('\n');
    const seenLetters = new Set<string>();

    for (const line of choiceLines) {
      const m = line.match(
        /^\s*(?:[-*•]\s*)?(?:\*\*|\*)?\(?([A-H])[\.\)]\s*(?:\*\*|\*)?\s*(.+)$/i
      );
      if (!m) continue;
      const letter = m[1].toUpperCase();
      if (seenLetters.has(letter)) continue;

      let rawChoiceText = m[2].trim();
      const isCorrectTag = /\*{0,2}\[(?:CORRETA|CORRECT|GABARITO)\]\*{0,2}/i.test(rawChoiceText) ||
        /✅/.test(rawChoiceText);
      const wasSelectedTag = /\*{0,2}\[(?:SUA RESPOSTA|YOUR ANSWER)\]\*{0,2}/i.test(rawChoiceText);

      const pctMatch = rawChoiceText.match(/\*?\((\d{1,3}%)\)\*?/);
      const percentage = pctMatch ? pctMatch[1] : undefined;

      rawChoiceText = rawChoiceText
        .replace(/\*{0,2}\[(?:CORRETA|CORRECT|GABARITO|SUA RESPOSTA|YOUR ANSWER)\]\*{0,2}/gi, '')
        .replace(/\*?\(\d{1,3}%\)\*?/g, '')
        .replace(/[✅❌]/g, '')
        .trim();

      const cleanText = stripInlineDisplayMd(rawChoiceText);
      if (!cleanText) continue;

      seenLetters.add(letter);
      choices.push({
        letter,
        text: cleanText,
        percentage,
        isCorrect: isCorrectTag,
        wasPreviouslySelected: wasSelectedTag
      });
    }

    // Se não havia seções explícitas ### Enunciado, extrai o enunciado antes da primeira alternativa
    let stem = sections.stem || '';
    if (!stem) {
      const lines = block.split('\n');
      const stemLines: string[] = [];
      for (let i = 1; i < lines.length; i++) {
        const l = lines[i];
        if (/^\s*(?:[-*•]\s*)?(?:\*\*|\*)?\(?A[\.\)]/i.test(l)) break;
        if (/^\s*-\s*\*\*(?:Disciplina|Sistema|Status|Gabarito|🖼️)/i.test(l)) continue;
        stemLines.push(l);
      }
      stem = stemLines.join('\n').trim();
    }

    // Determina gabarito final
    let correctChoice =
      choices.find((c) => c.isCorrect)?.letter ||
      (gabaritoHeaderMatch ? gabaritoHeaderMatch[1].toUpperCase() : '');

    if (correctChoice) {
      choices.forEach((c) => {
        if (c.letter === correctChoice) c.isCorrect = true;
      });
    }

    const explanation = (sections.explanation || '')
      .replace(/^\(Explicação ainda não liberada[^)]*\)$/i, '')
      .trim();

    // Se Educational Objective estiver dentro da explicação, extrai também para leitura rápida
    let educationalObjective = (sections.objective || '').trim();
    if (!educationalObjective && explanation) {
      const objMatch = explanation.match(/(?:Educational\s*Objective|Bottom\s*Line)\s*[:\-]?\s*([\s\S]{20,600})$/i);
      if (objMatch && objMatch[1]) {
        educationalObjective = objMatch[1].trim();
      }
    }

    const notes = sections.notes
      ? sections.notes
          .split('\n')
          .map((l) => l.replace(/^\s*(?:[-*>]|\*\*Nota:\*\*)\s*/gi, '').trim())
          .filter(Boolean)
      : [];

    if (stem || choices.length > 0) {
      parsed.push({
        id: `mdq_${idx + 1}_${qid}`,
        index: parsed.length + 1,
        qid,
        subject,
        system,
        stem,
        choices: choices.sort((a, b) => a.letter.charCodeAt(0) - b.letter.charCodeAt(0)),
        correctChoice,
        explanation,
        educationalObjective,
        notes,
        rawBlock: block
      });
    }
  });

  return parsed;
}

/**
 * Tradução client-side EN -> PT-BR com chunking seguro para questões médicas.
 */
export async function translateMedicalTextToPtBr(text: string): Promise<string> {
  const clean = cleanMarkdownForSpeech(text);
  if (!clean) return '';

  try {
    const chunks: string[] = [];
    let remaining = clean;
    while (remaining.length > 0) {
      if (remaining.length <= 1400) {
        chunks.push(remaining);
        break;
      }
      let splitIdx = remaining.lastIndexOf('. ', 1400);
      if (splitIdx < 400) splitIdx = remaining.lastIndexOf(' ', 1400);
      if (splitIdx < 200) splitIdx = 1400;
      chunks.push(remaining.slice(0, splitIdx + 1));
      remaining = remaining.slice(splitIdx + 1).trim();
    }

    const out: string[] = [];
    for (const chunk of chunks) {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pt&dt=t&q=${encodeURIComponent(
        chunk
      )}`;
      const res = await fetch(url);
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json) && Array.isArray(json[0])) {
          out.push(json[0].map((seg: any) => (seg && seg[0] ? seg[0] : '')).join(''));
        } else {
          out.push(chunk);
        }
      } else {
        out.push(chunk);
      }
    }
    return out.join(' ').trim();
  } catch {
    return clean;
  }
}

export const SAMPLE_USMLE_MARKDOWN = `# Caderno de Revisão Qbankly USMLE — Amostra de Corrida (2 questões)

## Questão 1 (QID: 4821)
- **Disciplina (Subject):** Internal Medicine
- **Sistema (System):** Cardiovascular System
- **Status:** ❌ INCORRETA | **Sua Resposta:** B | **Gabarito:** C | **Tempo:** 74s | **Acertos Globais:** 68%

### Enunciado
A 64-year-old man comes to the emergency department due to sudden-onset tearing chest pain radiating to the interscapular area for the past 45 minutes. He has a 15-year history of poorly controlled hypertension. Blood pressure is 188/104 mm Hg in the right arm and 152/88 mm Hg in the left arm. Pulse is 108/min. Cardiac auscultation reveals an early diastolic decrescendo murmur along the right sternal border. Electrocardiogram shows sinus tachycardia without ST-segment elevations. Which of the following is the most appropriate initial pharmacologic therapy?

### Alternativas
- **A)** Intravenous nitroprusside *(12%)*
- **B)** Oral aspirin and clopidogrel *(11%)* **[SUA RESPOSTA]**
- **C)** Intravenous esmolol *(68%)* **[CORRETA]**
- **D)** Intravenous unfractionated heparin *(6%)*
- **E)** Sublingual nitroglycerin *(3%)*

### Explicação Oficial
This patient presents with acute Stanford type A aortic dissection, evidenced by sudden tearing chest pain radiating to the back, pulse/blood pressure differential between arms, and an acute aortic regurgitation murmur. The first-line initial pharmacologic therapy is an intravenous beta-blocker such as esmolol or labetalol to reduce heart rate below 60/min and decrease left ventricular shear stress (dP/dt) on the aortic wall. Vasodilators like nitroprusside should never be given before adequate beta-blockade because reflex tachycardia increases aortic wall shear stress.

### Educational Objective / Bottom Line
In acute aortic dissection, administer an intravenous beta-blocker (esmolol or labetalol) first to lower heart rate and aortic wall shear stress before adding a vasodilator such as nicardipine or nitroprusside.

---

## Questão 2 (QID: 5194)
- **Disciplina (Subject):** Pediatrics
- **Sistema (System):** Respiratory System
- **Status:** ❌ INCORRETA | **Sua Resposta:** A | **Gabarito:** D | **Tempo:** 62s | **Acertos Globais:** 72%

### Enunciado
A 2-year-old boy is brought to the emergency department at 2 AM because of a harsh, barking cough and hoarseness that started tonight after two days of mild rhinorrhea and low-grade fever. Temperature is 38.1 C, respirations are 34/min, and oxygen saturation is 97% on room air. He has audible inspiratory stridor at rest with mild suprasternal retractions. He is sitting comfortably on his mother's lap and has no drooling. Which of the following is the most appropriate immediate management?

### Alternativas
- **A)** Oral amoxicillin-clavulanate *(8%)* **[SUA RESPOSTA]**
- **B)** Immediate endotracheal intubation *(7%)*
- **C)** Intravenous ceftriaxone *(6%)*
- **D)** Oral dexamethasone and nebulized racemic epinephrine *(72%)* **[CORRETA]**
- **E)** Inhaled albuterol *(7%)*

### Explicação Oficial
This child has moderate-to-severe viral croup (laryngotracheobronchitis), most commonly caused by parainfluenza virus, characterized by a barking cough, hoarseness, and inspiratory stridor at rest. Because stridor is present at rest, management includes systemic corticosteroids (single dose of oral or intramuscular dexamethasone) combined with nebulized racemic epinephrine for rapid reduction of subglottic mucosal edema.

### Educational Objective / Bottom Line
Patients with croup who exhibit inspiratory stridor at rest should receive both systemic dexamethasone and nebulized racemic epinephrine.
`;
